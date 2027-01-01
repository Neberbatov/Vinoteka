import io
import json
import unittest
from contextlib import closing
from unittest.mock import patch
from scripts import telegram_preview as preview
from scripts.telegram_preview import preview_photo, render_draft, recognize_yandex, FIELDS, EXTRA, Drafts, LabelConflict


class DraftTests(unittest.TestCase):
    def test_album_and_explicit_reply_merge_but_unrelated_chat_cannot(self):
        d = Drafts(clock=lambda: 0)
        d.add(42, {'media_group_id': 'a'}, {'name': 'Мерло', 'vintage': '2022'})
        self.assertEqual(d.add(42, {'media_group_id': 'a'}, {'region': 'Долина Дона'})['region'], 'Долина Дона')
        d.remember_reply(42, 100)
        reply = {'reply_to_message': {'message_id': 100}}
        self.assertEqual(d.add(42, reply, {'grape': 'Мерло'})['name'], 'Мерло')
        self.assertNotIn('name', d.add(43, reply, {'grape': 'Мерло'}))
        self.assertEqual(d.add(42, {}, {'name': 'Асти'}), {'name': 'Асти'})

    def test_conflicting_year_is_not_merged(self):
        d = Drafts(clock=lambda: 0)
        d.add(42, {'media_group_id': 'a'}, {'name': 'Мерло', 'vintage': '2022'})
        with self.assertRaises(LabelConflict):
            d.add(42, {'media_group_id': 'a'}, {'name': 'Мерло', 'vintage': '2019'})

    def test_expired_reply_starts_new_draft(self):
        now = [0]
        d = Drafts(clock=lambda: now[0]); d.add(42, {}, {'name':'Мерло'}); d.remember_reply(42, 100)
        now[0] = 1000
        self.assertEqual(d.add(42, {'reply_to_message': {'message_id': 100}}, {'name':'Асти'}), {'name':'Асти'})

PHOTO = {'chat': {'id': 42, 'type': 'private'}, 'from': {'id': 42}, 'photo': [{'file_id': 'small', 'width': 100, 'height': 100}, {'file_id': 'large', 'width': 700, 'height': 700}]}

class PreviewTests(unittest.TestCase):
    def test_pair_without_a_readable_name_does_not_confirm_identity(self):
        with patch.object(preview, 'recognize_yandex', return_value={'match': 'yes', 'name': None}), \
             patch.object(preview, 'lower_detail', return_value=None):
            with self.assertRaises(LabelConflict):
                preview.recognize_pair(b'front', b'back', 'key', 'folder', None)

    def test_bad_vintage_does_not_prevent_joint_detail_from_reading_harvest_year(self):
        initial = {'match': 'yes', 'name': 'Merlot', 'line': 'Classic', 'producer': 'Winery',
                   'region': 'Долина Дона', 'vintage': 'розлив 2023'}
        detail = {**initial, 'vintage': '2022'}
        with patch.object(preview, 'recognize_yandex', side_effect=[initial, detail]), \
             patch.object(preview, 'lower_detail', return_value=b'zoom'):
            self.assertEqual(preview.recognize_pair(b'front', b'back', 'key', 'folder', None)['vintage'], '2022')

    def test_unidentified_joint_zoom_does_not_supply_missing_fields(self):
        initial = {'match': 'yes', 'name': 'Merlot', 'vintage': None}
        detail = {'match': 'yes', 'name': None, 'vintage': '2022'}
        with patch.object(preview, 'recognize_yandex', side_effect=[initial, detail]), \
             patch.object(preview, 'lower_detail', return_value=b'zoom'):
            self.assertIsNone(preview.recognize_pair(b'front', b'back', 'key', 'folder', None)['vintage'])

    def test_operator_entered_vintage_is_outside_label_section(self):
        text = render_draft({'name': 'Merlot', 'vintage': '2022', 'manual_vintage': True, 'paired': True})
        label, manual = text.split('Указано вами')
        self.assertNotIn('Год урожая:', label)
        self.assertIn('Год урожая: 2022', manual)
        self.assertNotIn('Не указан или не читается', text)

    def test_tamagne_draft_hides_model_commentary_and_duplicate_style(self):
        from scripts.wine_web import Enrichment
        text=render_draft({'name':'Chateau Tamagne Zweigelt','vintage':'2024','style':'КРАСНОЕ СУХОЕ','inferred_style':'Красное сухое','notes':'Only front label visible. No specific geographic origin or appellation printed.'}, Enrichment())
        self.assertNotIn('Only front label visible',text)
        self.assertNotIn('Предположение о типе',text)
        self.assertIn('Подтверждённых дополнений из интернета нет.',text)

    def test_web_fields_are_separate_and_do_not_override_label(self):
        from scripts.wine_web import Enrichment
        source='https://producer.example/wine/2022'
        result=Enrichment({'region':'Долина Дона','grape':'Сира'},{'region':source,'grape':source})
        _, text=preview_photo(PHOTO,lambda _: True,lambda _: b'photo',lambda _: {'name':'Мерло','grape':'Мерло'},enrich=lambda _: result)
        self.assertIn('Из интернета',text);self.assertIn(source,text)
        self.assertIn('Долина Дона',text);self.assertIn('Сорт винограда: Мерло',text);self.assertNotIn('Сира',text)

    def test_producer_description_is_labeled_without_vintage_validation(self):
        from scripts.wine_web import Enrichment
        source = 'https://producer.example/wine/2022'
        result = Enrichment(producer_description='Аромат красных ягод.', producer_sources=(source,),
                            producer_status='matched')
        text = render_draft({'name': 'Мерло', 'vintage': '2024', 'paired': True}, result)
        self.assertIn('Год урожая: 2024', text)
        self.assertIn('Описание производителя · урожай не подтверждён\nАромат красных ягод.', text)
        self.assertIn(source, text)
        self.assertNotIn('дополнений из интернета нет', text)

    def test_manufacturer_lookup_unavailable_keeps_label(self):
        from scripts.wine_web import Enrichment
        text = render_draft({'name': 'Мерло', 'paired': True}, Enrichment(producer_status='unavailable'))
        self.assertIn('Название: Мерло', text)
        self.assertIn('Сведения производителя сейчас недоступны', text)

    def test_web_failure_keeps_label(self):
        def fail(_): raise TimeoutError()
        _, text=preview_photo(PHOTO,lambda _: True,lambda _: b'photo',lambda _: {'name':'Мерло'},enrich=fail)
        self.assertIn('Название: Мерло',text)
    def test_detail_fills_missing_fields_without_overwriting_front(self):
        front={'name':'Цимлянское. Мерло','country':'Россия','region':'Россия'}
        back={'name':'Вино «Цимлянское. Мерло»','region':'Долина Дона','vintage':'2022'}
        with patch.object(preview,'recognize_yandex',side_effect=[front,back]),patch.object(preview,'lower_detail',return_value=b'zoom'):
            self.assertEqual(preview.recognize_with_detail(b'jpeg','key','folder',None),{**front,'region':'Долина Дона','vintage':'2022','volume':None,'abv':None})

    def test_detail_does_not_fill_using_a_conflicting_producer(self):
        front={'name':'Merlot','producer':'A'}
        with patch.object(preview,'recognize_yandex',side_effect=[front,{'name':'Merlot','producer':'B','vintage':'2022'}]),patch.object(preview,'lower_detail',return_value=b'zoom'):
            self.assertEqual(preview.recognize_with_detail(b'jpeg','key','folder',None),front)

    def test_not_linked_never_downloads(self):
        def forbidden(*args): self.fail('unexpected processing')
        self.assertIn('привяжи', preview_photo(PHOTO, lambda _: False, forbidden, forbidden)[1])
        group = {**PHOTO, 'chat': {'id': 42, 'type': 'group'}}
        self.assertIsNone(preview_photo(group, forbidden, forbidden, forbidden))

    def test_linked_preview_marks_inference_and_missing_year(self):
        def download(file_id):
            self.assertEqual(file_id, 'large'); return b'photo'
        target, text = preview_photo(PHOTO, lambda uid: uid == 42, download, lambda _: {'name':'Martini Asti DOCG','country':'Италия','abv':'7,5%','volume':'750 мл','inferred_style':'белое сладкое игристое'})
        self.assertEqual(target, 42)
        for expected in ('Martini Asti DOCG', '750 мл', 'Предположение', 'год урожая', 'не сохранён'):
            self.assertIn(expected, text)

    def test_unreadable_does_not_guess(self):
        self.assertIn('контрэтикетки', render_draft({'name':None, 'vintage':'???'}))

    def test_failed_provider_does_not_report_success(self):
        def fail(_): raise TimeoutError()
        _, text = preview_photo(PHOTO, lambda _: True, lambda _: b'photo', fail)
        self.assertIn('Не удалось', text)

    def test_preview_does_not_expose_unreadable_control_characters(self):
        self.assertIn('контрэтикетки', render_draft({'name':'test\u0000'}))

    def test_api_receives_only_photo_and_instructions_not_chat_identity(self):
        expected = dict.fromkeys((*FIELDS, *EXTRA)); expected['name'] = 'Martini Asti DOCG'
        def fake(request, timeout):
            self.assertEqual(request.full_url, 'https://ai.api.cloud.yandex.net/v1/responses')
            self.assertEqual(request.get_header('Authorization'), 'Api-Key test-key')
            payload = json.loads(request.data)
            self.assertIs(payload['store'], False)
            self.assertEqual(set(payload['input'][0]['content'][0]), {'type', 'image_url', 'detail'})
            result = {'status':'completed','output':[{'type':'message','content':[{'type':'output_text','text':json.dumps(expected)}]}]}
            return closing(io.BytesIO(json.dumps(result).encode()))
        self.assertEqual(recognize_yandex(b'\xff\xd8\xffmock', 'test-key', 'test-folder', fake), expected)
