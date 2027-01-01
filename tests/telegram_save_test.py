import unittest
from scripts.telegram_save import SaveDrafts

class SaveTest(unittest.TestCase):
 def test_control_label_keeps_brand_and_manufacturer_separate(self):
  drafts=SaveDrafts(); d={'name':'Цвайгельт','brand':'CHATEAU TAMAGNE','line':'Par La Mer','producer':'ООО «Кубань-Вино»','vintage':'2024','notes':'not personal notes','photoIds':['not a photo']}
  token=drafts.offer(42,d)
  card=drafts.confirm(42,token,lambda _chat,_request,data:data)
  self.assertEqual(card,{'name':'Цвайгельт','brand':'CHATEAU TAMAGNE','winery':'ООО «Кубань-Вино»','year':'2024','country':'','region':'','grape':'','alcohol':'','style':'','wineType':''})

 def test_missing_manufacturer_stays_empty_even_when_brand_is_known(self):
  drafts=SaveDrafts(); d={'name':'Цвайгельт','brand':'CHATEAU TAMAGNE','vintage':'2024'}
  token=drafts.offer(42,d)
  self.assertIsNotNone(token)
  card=drafts.confirm(42,token,lambda _chat,_request,data:data)
  self.assertEqual(card['winery'],'')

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
