"""Explicit, short-lived, chat-bound confirmation for a recognized wine."""
import re
import time
from uuid import NAMESPACE_URL, uuid4, uuid5


def text_draft(text):
    keys = {'название':'name','бренд':'brand','производитель':'producer','год':'vintage','год урожая':'vintage',
            'регион':'region','страна':'country','сорт':'grape','тип':'style','крепость':'abv'}
    lines = text.splitlines()
    draft = {'_manual_text': True}
    if len(text)>1400 or not lines or lines[0].strip().casefold()!='/wine':
        return None
    for line in lines[1:]:
        if not line.strip():
            continue
        key, sep, value = line.partition(':')
        field = keys.get(key.strip().casefold())
        if not sep or not field or field in draft or not value.strip() or any(ord(c)<32 for c in value):
            return None
        draft[field]=value.strip()
    if not draft.get('name') or not (draft.get('brand') or draft.get('producer')):
        return None
    year=draft.get('vintage')
    if isinstance(year,str) and not re.fullmatch(r'(?:18|19|20)[0-9]{2}',year):
        return None
    return draft


class SaveDrafts:
    def __init__(self):
        self.pending = {}

    def offer(self, uid, draft):
        self.clear(uid)
        now=time.monotonic()
        self.pending={key:value for key,value in self.pending.items() if value[0]>now}
        if len(self.pending)>=500:
            return None
        def value(key, limit):
            v=draft.get(key)
            if not isinstance(v,str) or any(ord(c)<32 for c in v): return ''
            return v.strip()[:limit]
        name, brand, maker, year=value('name',160),value('brand',120),value('producer',120),value('vintage',4)
        if not name or not (brand or maker) or not re.fullmatch(r'(?:18|19|20)[0-9]{2}',str(draft.get('vintage','')).strip()):
            return None
        kind=value('style',100).casefold()
        style=next((x for x in ('Игристое','Красное','Белое','Розовое') if x.casefold()[:4] in kind),'')
        wine_type=next((x for x,term in [('Полусладкое','полуслад'),('Полусухое','полусух'),('Сухое','сух'),('Сладкое','слад'),('Брют','брют')] if term in kind),'')
        card={'name':name,'brand':brand,'winery':maker,'year':year,'country':value('country',80),'region':value('region',120),'grape':value('grape',120),'alcohol':value('abv',20),'style':style,'wineType':wine_type}
        token=uuid4().hex
        source=draft.get('_telegram_source')
        request=uuid5(NAMESPACE_URL,f'vinoteka:telegram:import:v1:{uid}:{source}').hex if source else token
        self.pending[uid]=(now+900,token,card,request)
        return 'save:'+token

    def clear(self, uid):
        self.pending.pop(uid,None)

    def confirm(self, uid, callback, store):
        current=self.pending.get(uid)
        if not current or current[0]<=time.monotonic() or callback!='save:'+current[1]:
            return None
        return store(uid,current[3],current[2])
