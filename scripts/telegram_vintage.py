"""Short-lived, chat-local follow-up; never writes to the diary."""
import re
import time

YEAR = re.compile(r'(?:18|19|20)[0-9]{2}|2100')
PROMPT = 'Уточните год урожая: отправьте его четырьмя цифрами, например 2022.'


def private_id(message, *, allow_forward_photo=False):
    chat, sender = message.get('chat', {}), message.get('from', {})
    uid = sender.get('id')
    return uid if (type(uid) is int and uid > 0 and chat.get('id') == uid and chat.get('type') == 'private'
                   and not sender.get('is_bot') and ('forward_origin' not in message
                       or (allow_forward_photo and bool(message.get('photo'))))) else None


class VintagePrompts:
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.pending = {}

    def offer(self, message, draft):
        uid = private_id(message, allow_forward_photo=True)
        if uid is None:
            return None
        now = self.clock()
        for chat, (expiry, _) in list(self.pending.items()):
            if expiry <= now:
                del self.pending[chat]
        self.pending.pop(uid, None)
        name, year = draft.get('name'), draft.get('vintage')
        if not isinstance(name, str) or not name.strip() or (isinstance(year, str) and YEAR.fullmatch(year.strip())):
            return None
        self.pending[uid] = (now + 900, dict(draft))
        return PROMPT

    def answer(self, message, linked, render, update=None):
        uid = private_id(message)
        raw = message.get('text')
        raw = raw.strip() if isinstance(raw, str) else ''
        if uid not in self.pending or not re.match(r'[0-9]', raw):
            return None
        expiry, draft = self.pending[uid]
        if expiry <= self.clock() or not linked(uid):
            self.pending.pop(uid, None)
            return None
        if not YEAR.fullmatch(raw):
            return uid, PROMPT
        confirmed = {**draft, 'vintage': raw, 'manual_vintage': True}
        text = render(confirmed)
        self.pending.pop(uid, None)
        if update is not None:
            update(uid, confirmed)
        return uid, text
