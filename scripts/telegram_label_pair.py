"""Collect two photos before recognition; don't download the first prematurely."""
import time

if __package__:
    from .grape_dictionary import normalize_grape_field
    from .telegram_vintage import private_id
    from .telegram_preview import LabelConflict
else:
    from grape_dictionary import normalize_grape_field
    from telegram_vintage import private_id
    from telegram_preview import LabelConflict

ASK = 'Пришли фото обратной стороны этой же бутылки. Разберу обе этикетки вместе.'
SKIP = 'no_back:'


class LabelPair:
    def __init__(self, clock=time.monotonic, *, grape_lookup=None):
        self.clock = clock
        self.grape_lookup = grape_lookup
        self.pending = {}

    def skip_button(self, uid):
        state = self.pending.get(uid)
        if state and state[0] > self.clock() and type(state[4]) is int and state[4] > 0:
            return SKIP + str(state[4])
        return None

    def skip_back(self, uid, callback, linked, permit, download, recognize, acknowledge):
        if not callback or self.skip_button(uid) != callback:
            return 'Запрос уже закрыт или устарел.', None
        try:
            if not linked(uid):
                self.pending.pop(uid, None)
                return 'Сначала привяжи Telegram в аккаунте «Винотеки».', None
            if not permit(uid):
                return 'Слишком много запросов. Попробуй позже.', None
            acknowledge()
            _, file_id, _, group, mid = self.pending[uid]
            draft = normalize_grape_field(recognize(download(file_id)), self.grape_lookup)
            if not draft.get('name'):
                return 'Не удалось прочитать название по этому фото. Пришли более чёткий снимок этикетки.', None
            self.pending.pop(uid, None)
            return None, {**draft, 'front_only': True, '_telegram_source': f'album:{group}' if group else f'photo:{mid}'}
        except Exception:
            return 'Не удалось разобрать этикетку. Попробуй ещё раз позже. Ничего не сохранено.', None

    def receive(self, message, linked, permit, download, recognize):
        uid = private_id(message, allow_forward_photo=True)
        if uid is None or not message.get('photo'):
            return None
        now = self.clock()
        self.pending = {user: state for user, state in self.pending.items() if state[0] > now}
        try:
            if not linked(uid):
                self.pending.pop(uid, None)
                return uid, 'Сначала привяжи Telegram в аккаунте «Винотеки».', None
            images = [p for p in message['photo'] if isinstance(p.get('file_id'),str) and 0 < p.get('file_size',1) <= 5_000_000]
            if not images:
                return uid, 'Пришли фото размером до 5 МБ.', None
            image = max(images, key=lambda p:p.get('width',0)*p.get('height',0))
            fid = image['file_id']
            identity = image.get('file_unique_id') or fid
            group = message.get('media_group_id')
            previous = self.pending.get(uid)
            # Items from an explicit album must not consume a photo from another upload.
            if not previous or previous[3] != group:
                if previous is None and len(self.pending) >= 500:
                    return uid, 'Слишком много запросов. Попробуй позже.', None
                self.pending[uid] = (now+900,fid,identity,group,message.get('message_id'))
                return uid, ASK, None
            if previous[2] == identity:
                return uid, ASK, None
            if not permit(uid):
                return uid, 'Слишком много запросов. Попробуй позже.', None
            draft = recognize(download(previous[1]), download(fid))
            self.pending.pop(uid, None)
            return uid, None, normalize_grape_field(draft, self.grape_lookup)
        except LabelConflict:
            self.pending.pop(uid, None)
            return uid, 'Не удалось подтвердить, что это одно вино. Пришли заново сначала лицевую, затем обратную сторону одной бутылки.', None
        except Exception:
            return uid, 'Не удалось разобрать пару фото. Попробуй ещё раз позже. Ничего не сохранено.', None
