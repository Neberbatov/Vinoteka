"""Collect two photos before recognition; don't download the first prematurely."""
import time

if __package__:
    from .telegram_vintage import private_id
    from .telegram_preview import LabelConflict
else:
    from telegram_vintage import private_id
    from telegram_preview import LabelConflict

ASK = 'Пришли фото обратной стороны этой же бутылки. Разберу обе этикетки вместе.'


class LabelPair:
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.pending = {}

    def receive(self, message, linked, permit, download, recognize):
        uid = private_id(message)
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
                self.pending[uid] = (now+900,fid,identity,group)
                return uid, ASK, None
            if previous[2] == identity:
                return uid, ASK, None
            if not permit(uid):
                return uid, 'Слишком много запросов. Попробуй позже.', None
            draft = recognize(download(previous[1]), download(fid))
            self.pending.pop(uid, None)
            return uid, None, draft
        except LabelConflict:
            self.pending.pop(uid, None)
            return uid, 'Не удалось подтвердить, что это одно вино. Пришли заново сначала лицевую, затем обратную сторону одной бутылки.', None
        except Exception:
            return uid, 'Не удалось разобрать пару фото. Попробуй ещё раз позже. Ничего не сохранено.', None
