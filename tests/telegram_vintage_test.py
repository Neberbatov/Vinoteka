import unittest
from scripts.telegram_vintage import VintagePrompts


def msg(uid=42, **kw):
    return {'chat':{'id':uid,'type':'private'},'from':{'id':uid},**kw}

class VintageTests(unittest.TestCase):
    def setUp(self):
        self.now=0
        self.flow=VintagePrompts(clock=lambda: self.now)
        self.draft={'name':'Мерло','vintage':None}
        self.link=lambda uid: uid==42
        self.render=lambda data: str(data)

    def reply(self,text,uid=42,**kw):
        return self.flow.answer(msg(uid,text=text,**kw),self.link,self.render)

    def test_prompt_then_update_same_draft(self):
        self.assertIn('Уточните год урожая',self.flow.offer(msg(),self.draft))
        self.assertIn('четырьмя цифрами',self.reply('22')[1])
        self.assertEqual(self.reply('2022'),(42,"{'name': 'Мерло', 'vintage': '2022', 'manual_vintage': True}"))
        self.assertIsNone(self.reply('2023'))

    def test_known_year_clears_previous_prompt(self):
        self.flow.offer(msg(),self.draft)
        self.assertIsNone(self.flow.offer(msg(),{**self.draft,'vintage':'2021'}))
        self.assertIsNone(self.reply('2022'))

    def test_chat_binding_and_expiry(self):
        self.flow.offer(msg(),self.draft)
        self.assertIsNone(self.reply('2022',43))
        self.assertIsNone(self.flow.answer(msg(text='2022'),lambda _:False,self.render))
        self.flow.offer(msg(),self.draft)
        self.now=1000
        self.assertIsNone(self.reply('2022'))

    def test_commands_and_unrelated_text_are_ignored(self):
        self.flow.offer(msg(),self.draft)
        self.assertIsNone(self.reply('/start abc'))
        self.assertIsNone(self.reply('спасибо'))
        self.assertIn('2022',self.reply('2022')[1])
