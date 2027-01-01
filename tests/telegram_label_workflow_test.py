"""Exercise the bot's real polling/label flow without Telegram, Yandex or SQL writes."""
import base64
import importlib
import io
import json
import os
import sys
import unittest
from contextlib import nullcontext
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

from scripts import telegram_pairing, telegram_preview, wine_web


class EndOfUpdates(BaseException):
    pass


class LabelWorkflowTests(unittest.TestCase):
    def run_flow(self, *, album=False, match='yes', vintage=None, confirm=False):
        events, replies = [], []
        chat = {'id': 42, 'type': 'private'}
        sender = {'id': 42}
        images = {side: b'\xff\xd8\xff' + side.encode() for side in ('front', 'back')}

        def photo(side):
            message = {'chat': chat, 'from': sender, 'photo': [{'file_id': side}]}
            if album:
                message['media_group_id'] = 'same-album'
            return message

        def message(text):
            return {'chat': chat, 'from': sender, 'text': text}

        def updates():
            if album:
                yield [{'update_id': 1, 'message': photo('front')},
                       {'update_id': 2, 'message': photo('back')}]
            else:
                yield [{'update_id': 1, 'message': photo('front')}]
                yield [{'update_id': 2, 'message': photo('back')}]
            yield [{'update_id': 3, 'message': message('22')},
                   {'update_id': 4, 'message': message('2022')}]
            if confirm:
                self.assertNotIn('store', [e[0] for e in events])
                button = replies[-1]['reply_markup']['inline_keyboard'][0][0]
                self.assertEqual(button['text'], 'Сохранить в Винотеку')
                yield [{'update_id': 5, 'callback_query': {'id': 'callback', 'from': sender,
                        'message': {'chat': chat}, 'data': button['callback_data']}}]

        def execute(sql, params: tuple = ()):
            if 'photo_preview_allowed' in sql or 'has_function_privilege' in sql:
                return SimpleNamespace(fetchone=lambda: (True,))
            if 'import_wine' in sql:
                events.append(('store', params[0], json.loads(params[2])))
                return SimpleNamespace(fetchone=lambda: ('added',))
            self.fail(f'unexpected SQL: {sql}')

        def enrich(label, *_args, **_kwargs):
            events.append(('search', label.get('vintage')))
            return wine_web.Enrichment()

        batches = updates()
        def open_request(request, timeout):
            if isinstance(request, str):
                side = request.rsplit('/', 1)[-1].removesuffix('.jpg')
                events.append(('download', side))
                return io.BytesIO(images[side])
            params = json.loads(request.data)
            if request.full_url == 'https://ai.api.cloud.yandex.net/v1/responses':
                content = params['input'][0]['content']
                events.append(('recognize', [base64.b64decode(image['image_url'].split(',', 1)[1])
                                             for image in content]))
                model = dict.fromkeys((*telegram_preview.FIELDS, *telegram_preview.EXTRA, 'brand', 'line', 'match'))
                model.update(name='Merlot', producer='Winery', line='Selection',
                             region='Долина Дона', match=match, vintage=vintage)
                data = {'status': 'completed', 'output': [{'type': 'message', 'content': [
                    {'type': 'output_text', 'text': json.dumps(model)}]}]}
            else:
                method = request.full_url.rsplit('/', 1)[-1]
                if method == 'getMe':
                    result = {'username': telegram_pairing.BOT}
                elif method == 'getWebhookInfo':
                    result = {'url': ''}
                elif method == 'getUpdates':
                    result = next(batches, None)
                    if result is None:
                        raise EndOfUpdates
                elif method == 'getFile':
                    result = {'file_path': f"photos/{params['file_id']}.jpg"}
                elif method == 'sendMessage':
                    replies.append(params)
                    events.append(('send', params['text']))
                    result = {}
                elif method == 'answerCallbackQuery':
                    events.append(('callback_answer', params['text']))
                    result = True
                else:
                    self.fail(f'unexpected method: {method}')
                data = {'ok': True, 'result': result}
            return io.BytesIO(json.dumps(data).encode())

        modules = {name: importlib.import_module(f'scripts.{name}') for name in (
            'telegram_preview', 'telegram_label_pair', 'telegram_vintage', 'telegram_save', 'wine_web')}
        db_module = ModuleType('psycopg')
        setattr(db_module, 'connect', lambda *_args, **_kwargs: nullcontext(SimpleNamespace(execute=execute)))
        modules['psycopg'] = db_module
        env = {'VINOTEKA_TELEGRAM_BOT_TOKEN': '1:offline', 'VINOTEKA_PAIRING_DATABASE_URL': 'offline',
               'VINOTEKA_PAIRING_CA': 'offline', 'VINOTEKA_YANDEX_API_KEY': 'offline',
               'VINOTEKA_YANDEX_FOLDER_ID': 'offline'}
        with patch.dict(sys.modules, modules), patch.dict(os.environ, env), \
             patch.object(telegram_preview, 'lower_detail', return_value=None), \
             patch.object(wine_web, 'enrich_wine', enrich), \
             patch.object(telegram_pairing, 'build_opener', return_value=SimpleNamespace(open=open_request)), \
             patch.object(telegram_pairing.time, 'sleep', side_effect=AssertionError('unexpected worker retry')), \
             patch('builtins.print'):
            with self.assertRaises(EndOfUpdates):
                telegram_pairing.main()
        self.assertIn('обратной стороны', events[0][1])
        self.assertEqual(events[1:4], [('download', 'front'), ('download', 'back'),
                                      ('recognize', [images['front'], images['back']])])
        return events, replies

    def test_sequential_photos_ask_for_year_then_only_save_on_confirmation(self):
        events, replies = self.run_flow(confirm=True)
        self.assertIn('Уточните год урожая', replies[2]['text'])
        self.assertIn('четырьмя цифрами', replies[3]['text'])
        self.assertIn('Указано вами\nГод урожая: 2022', replies[4]['text'])
        self.assertTrue(all('reply_markup' not in reply for reply in replies[:-1]))
        stored = [e for e in events if e[0] == 'store']
        self.assertEqual([(e[1], e[2]['year']) for e in stored], [(42, '2022')])

    def test_album_runs_joint_recognition_before_search_and_never_asks_when_year_known(self):
        events, replies = self.run_flow(album=True, vintage='2024')
        self.assertEqual(events[4], ('search', '2024'))
        self.assertEqual(len(replies), 2)
        self.assertIn('Год урожая: 2024', replies[-1]['text'])
        self.assertFalse(any(event[0] == 'store' for event in events))

    def test_mismatch_and_uncertain_pair_do_not_search_offer_or_save(self):
        for match in ('no', 'unknown'):
            with self.subTest(match=match):
                events, replies = self.run_flow(album=True, match=match)
                self.assertEqual([e[0] for e in events], ['send', 'download', 'download', 'recognize', 'send'])
                self.assertIn('одно вино', replies[-1]['text'])
                self.assertNotIn('reply_markup', replies[-1])
