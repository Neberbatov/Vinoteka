import unittest
from scripts.telegram_save import SaveDrafts

class SaveTest(unittest.TestCase):
 def test_explicit_chat_bound_confirm_reuses_request_on_retry(self):
  drafts=SaveDrafts(); d={'name':'Wine','producer':'Maker','vintage':'2024','style':'Красное сухое'}
  data=drafts.offer(42,d); self.assertIsNotNone(data)
  self.assertIsNone(drafts.confirm(43,data,lambda *_:self.fail('foreign chat')))
  calls=[]
  def store(uid,req,card):
   calls.append((uid,req,card)); return 'added'
  self.assertEqual(drafts.confirm(42,data,store),'added')
  self.assertEqual(drafts.confirm(42,data,store),'added')
  self.assertEqual(calls[0],calls[1]); self.assertEqual(calls[0][2]['wineType'],'Сухое')
 def test_incomplete_card_never_offers_save(self):
  self.assertIsNone(SaveDrafts().offer(42,{'name':'Wine'}))
