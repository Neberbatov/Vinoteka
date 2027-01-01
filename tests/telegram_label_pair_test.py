import unittest
from scripts.telegram_label_pair import LabelPair

def photo(uid, fid):
    return {'chat':{'id':uid,'type':'private'},'from':{'id':uid},'photo':[{'file_id':fid,'width':80,'height':100}]}

class LabelPairTests(unittest.TestCase):
    def test_conflicting_pair_is_not_sent_as_draft(self):
        from scripts.telegram_preview import LabelConflict
        flow=LabelPair()
        def reject(*_): raise LabelConflict('different wine')
        args=(lambda _:True,lambda _:True,lambda fid:fid.encode(),reject)
        flow.receive(photo(1,'front'),*args)
        uid, text, draft=flow.receive(photo(1,'wrong-back'),*args)
        self.assertEqual(uid,1);self.assertIsNone(draft)
        self.assertIn('одно вино',text)
        self.assertIn('обратной стороны',flow.receive(photo(1,'new-front'),*args)[1])
    def test_waits_for_back_then_calls_recognizer_once(self):
        calls=[]
        flow=LabelPair()
        def recognize(a,b):
            calls.append((a,b)); return {'name':'Zweigelt','brand':'Château Tamagne','line':'Par La Mer'}
        args=(lambda _:True,lambda _:True,lambda fid:fid.encode(),recognize)
        self.assertIn('обратной стороны',flow.receive(photo(1,'front'),*args)[1])
        self.assertEqual(calls,[])
        flow.receive(photo(2,'other'),*args)
        result=flow.receive(photo(1,'back'),*args)
        self.assertEqual(calls,[(b'front',b'back')]);self.assertEqual(result[2]['line'],'Par La Mer')

    def test_album_starts_its_own_pair_instead_of_using_pending_standalone(self):
        calls = []
        flow = LabelPair()
        draft = {'name': 'Zweigelt'}
        def download(fid):
            calls.append(fid)
            return fid.encode()
        def recognize(front, back):
            calls.append((front, back))
            return draft
        args = (lambda _: True, lambda _: True, download, recognize)
        flow.receive(photo(1, 'abandoned-front'), *args)
        front = {**photo(1, 'album-front'), 'media_group_id': 'album-1'}
        back = {**photo(1, 'album-back'), 'media_group_id': 'album-1'}
        self.assertIn('обратной стороны', flow.receive(front, *args)[1])
        self.assertEqual(calls, [])
        self.assertEqual(flow.receive(back, *args), (1, None, draft))
        self.assertEqual(calls, ['album-front', 'album-back', (b'album-front', b'album-back')])

    def test_distinct_albums_never_make_one_pair(self):
        def unexpected(*_):
            self.fail('unrelated albums reached recognition')
        flow = LabelPair()
        args = (lambda _: True, lambda _: True, unexpected, unexpected)
        flow.receive({**photo(1, 'first'), 'media_group_id': 'album-1'}, *args)
        new = flow.receive({**photo(1, 'second'), 'media_group_id': 'album-2'}, *args)
        self.assertIn('обратной стороны', new[1])
        self.assertIsNone(new[2])

    def test_unlinked_expired_and_duplicate(self):
        now=[0]; flow=LabelPair(clock=lambda: now[0])
        args=(lambda uid:uid==1,lambda _:True,lambda _:self.fail('downloaded'),lambda *_:self.fail('recognized'))
        self.assertIn('привяжи',flow.receive(photo(2,'front'),*args)[1]); flow.receive(photo(1,'front'),*args)
        self.assertIn('обратной стороны',flow.receive(photo(1,'front'),*args)[1]);now[0]=1000
        self.assertIn('обратной стороны',flow.receive(photo(1,'back'),*args)[1])
