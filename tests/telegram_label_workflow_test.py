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
    def run_flow(self, *, album=False, match='yes', vintage=None, confirm=False, text_entry=None, front_only=False, missing_brand=False, forwarded=False):
        events, replies = [], []
        chat = {'id': 42, 'type': 'private'}
        sender = {'id': 42}
        images = {side: b'\xff\xd8\xff' + side.encode() for side in ('front', 'back')}

        def photo(side):
            message = {'chat': chat, 'from': sender, 'message_id': 11 if side=='front' else 12, 'photo': [{'file_id': side}]}
            if forwarded:
                message['forward_origin'] = {'type':'hidden_user','sender_user_name':'Original sender'}
            if album:
                message['media_group_id'] = 'same-album'
            return message

        def message(text):
            return {'chat': chat, 'from': sender, 'message_id': 15, 'text': text}

        def updates():
            if text_entry is not None:
                yield [{'update_id': 1, 'message': message(text_entry)}]
            elif album:
                yield [{'update_id': 1, 'message': photo('front')},
                       {'update_id': 2, 'message': photo('back')}]
            else:
                yield [{'update_id': 1, 'message': photo('front')}]
                if front_only:
                    self.assertEqual([e[0] for e in events], ['send'])
                    buttons = replies[0].get('reply_markup', {}).get('inline_keyboard', [[]])[0]
                    self.assertEqual([b['text'] for b in buttons], ['Нет фото'])
                    query = {'id': 'skip', 'from': sender, 'message': {'chat': chat}, 'data': buttons[0]['callback_data']}
                    yield [{'update_id': 2, 'callback_query': {**query, 'from': {'id': 43}}},
                           {'update_id': 3, 'callback_query': query},
                           {'update_id': 4, 'callback_query': {**query, 'id': 'duplicate'}}]
                else:
                    yield [{'update_id': 2, 'message': photo('back')}]
            if text_entry is None and vintage is None:
                yield [{'update_id': 5, 'message': message('22')},
                       {'update_id': 6, 'message': message('2022')}]
            if missing_brand:
                self.assertIn('название бренда', replies[-1]['text'])
                self.assertNotIn('/brand', replies[-1]['text'])
                yield [{'update_id': 12, 'message': message('Primum Alveus')}]
            if confirm:
                self.assertNotIn('store', [e[0] for e in events])
                self.assertTrue(replies and 'reply_markup' in replies[-1], 'no confirmation offered')
                button = replies[-1]['reply_markup']['inline_keyboard'][0][0]
                self.assertEqual(button['text'], 'Сохранить в Винотеку')
                yield [{'update_id': 13, 'callback_query': {'id': 'callback', 'from': sender,
                        'message': {'chat': chat}, 'data': button['callback_data']}}]

        def execute(sql, params: tuple = ()):
            if 'photo_preview_allowed' in sql or 'has_function_privilege' in sql:
                return SimpleNamespace(fetchone=lambda: (True,))
            if 'import_wine' in sql:
                events.append(('store', params[0], json.loads(params[2]), params[1]))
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
                model.update(name='Merlot', producer='Winery', brand='Winery' if front_only else None, line='Selection',
                             region='Долина Дона', match=match, vintage=vintage)
                if front_only:
                    self.assertIn('Only the front label is supplied', params['instructions'])
                    self.assertIn('brand, line', params['instructions'])
                    self.assertEqual(params['reasoning'], {'effort': 'none'})
                    model.pop('match')
                    if missing_brand:
                        model['brand'] = None
                    model['grape']='Шампань (или Пино Блан, если требуется уточнение от производителя, но на этикетке не указано)'
                    model['style']='Блан де Блан'
                    model['name']='PRIMUM ALVEUS BLANC DE BLANCS BRUT'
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
            'telegram_preview', 'telegram_label_pair', 'telegram_vintage', 'telegram_save', 'wine_web', 'grape_dictionary')}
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
        if text_entry is None and not front_only:
            self.assertIn('обратной стороны', events[0][1])
            self.assertEqual(events[1:4], [('download', 'front'), ('download', 'back'),
                                          ('recognize', [images['front'], images['back']])])
        return events, replies

    def test_skip_back_photo_recognizes_only_front_and_keeps_confirmation(self):
        events, replies = self.run_flow(front_only=True, confirm=True)
        self.assertEqual([e[1] for e in events if e[0] == 'download'], ['front'])
        self.assertEqual([e[1] for e in events if e[0] == 'recognize'], [[b'\xff\xd8\xfffront']])
        self.assertTrue(any('Уточните год урожая' in reply['text'] for reply in replies))
        self.assertIn('Указано вами\nГод урожая: 2022', replies[-1]['text'])
        card = next(e[2] for e in events if e[0] == 'store')
        self.assertEqual((card['year'],card['brand'],card['winery']),('2022','Winery',''))
        self.assertNotIn('Чтобы дополнить', replies[-1]['text'])
        self.assertNotIn('Сорт винограда:', replies[-1]['text'])
        self.assertIn('Тип и вид на этикетке: Брют', replies[-1]['text'])
        self.assertEqual((card['grape'],card['wineType']),('','Брют'))

    def test_redelivered_photo_pair_after_restart_keeps_same_import_request(self):
        def replay():
            events, _ = self.run_flow(confirm=True)
            return next(e[3] for e in events if e[0] == 'store')
        self.assertEqual(replay(), replay())

    def test_front_without_brand_prompts_then_can_save(self):
        events, replies = self.run_flow(front_only=True, vintage='2019', missing_brand=True, confirm=True)
        self.assertIn('Бренд: Primum Alveus', replies[-1]['text'])
        card = next(e[2] for e in events if e[0] == 'store')
        self.assertEqual((card['year'],card['brand'],card['winery']),('2019','Primum Alveus',''))

    def test_forwarded_photos_use_current_chat_and_still_ask_for_year(self):
        events, replies = self.run_flow(forwarded=True, confirm=True)
        self.assertIn('Уточните год урожая', replies[2]['text'])
        self.assertEqual([e[1] for e in events if e[0] == 'store'], [42])

    def test_forwarded_front_can_be_used_without_back_photo(self):
        events, replies = self.run_flow(forwarded=True, front_only=True, confirm=True)
        self.assertEqual([e[1] for e in events if e[0] == 'download'], ['front'])
        self.assertIn('Год урожая: 2022', replies[-1]['text'])

    def test_explicit_text_draft_saves_only_after_confirmation(self):
        events, replies = self.run_flow(confirm=True, text_entry='/wine\nНазвание: Саперави\nПроизводитель: Долина\nГод: 2022')
        self.assertIn('Саперави', replies[0]['text'])
        self.assertFalse(any(e[0] in ('recognize', 'search', 'download') for e in events))
        card = next(e[2] for e in events if e[0] == 'store')
        self.assertEqual((card['name'],card['winery'],card['year'],card['style']),('Саперави','Долина','2022',''))

    def test_sequential_photos_ask_for_year_then_only_save_on_confirmation(self):
        events, replies = self.run_flow(confirm=True)
        self.assertIn('Уточните год урожая', replies[2]['text'])
        self.assertIn('четырьмя цифрами', replies[3]['text'])
        self.assertIn('Указано вами\nГод урожая: 2022', replies[4]['text'])
        self.assertTrue(all('reply_markup' not in reply for reply in replies[1:-1]))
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
