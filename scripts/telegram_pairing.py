"""Dedicated Telegram poller. Requires a login limited to vinoteka_pairing.claim."""
import json
import os
import re
import time
from urllib.request import build_opener, HTTPRedirectHandler, Request

BOT = 'Vinoteka_byDK_bot'
UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'


def pairing_request(message):
    chat, sender = message.get('chat', {}), message.get('from', {})
    user = sender.get('id')
    if ('forward_origin' in message or chat.get('type') != 'private' or type(user) is not int
            or user <= 0 or user != chat.get('id') or sender.get('is_bot')):
        return None
    pattern = rf'/start(?:@{BOT})?\s+({UUID})\s*'
    match = re.fullmatch(pattern, message.get('text') or '', re.IGNORECASE)
    return (match[1].lower(), user) if match else None


def handle_message(message, claim, send):
    parsed = pairing_request(message)
    if not parsed:
        return
    ticket, chat = parsed
    code = claim(ticket, chat)
    if code:
        send(chat, 'Код привязки придёт отдельным сообщением. Скопируй его и вставь в «Винотеке», где начал привязку. Никому не пересылай код.')
        send(chat, code)
    else:
        send(chat, 'Ссылка больше не действует. Создай новую в аккаунте «Винотеки».')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def main():
    token = os.environ.get('VINOTEKA_TELEGRAM_BOT_TOKEN', '')
    dsn = os.environ.get('VINOTEKA_PAIRING_DATABASE_URL')
    ca = os.environ.get('VINOTEKA_PAIRING_CA')
    if not dsn or not ca or not re.fullmatch(r'[0-9]+:[A-Za-z0-9_-]+', token):
        raise SystemExit('Missing dedicated pairing configuration')
    import psycopg
    from telegram_preview import MAX_BYTES, recognize_pair, render_draft
    from telegram_label_pair import LabelPair
    from telegram_vintage import VintagePrompts
    from telegram_save import SaveDrafts
    from wine_web import enrich_wine
    opener = build_opener(NoRedirect())
    vision_key = os.environ.get('VINOTEKA_YANDEX_API_KEY')
    vision_folder = os.environ.get('VINOTEKA_YANDEX_FOLDER_ID')
    attempts = []
    pairs = LabelPair()
    vintage = VintagePrompts()
    saves = SaveDrafts()

    def lookup(label):
        return enrich_wine(label, vision_key, vision_folder, trusted_sources={})

    def render_answer(label):
        try:
            return render_draft(label, lookup(label))
        except Exception:
            return render_draft(label)

    def permit(chat):
        now = time.monotonic()
        attempts[:] = [(stamp, uid) for stamp, uid in attempts if now-stamp < 3600]
        if len(attempts) >= 30 or sum(uid == chat for _, uid in attempts) >= 5:
            return False
        attempts.append((now, chat))
        return True

    def api(method, **params):
        data = json.dumps(params).encode()
        req = Request(f'https://api.telegram.org/bot{token}/{method}', data=data,
                      headers={'Content-Type': 'application/json'})
        with opener.open(req, timeout=40) as res:
            reply = json.load(res)
        if reply.get('ok') is not True:
            raise RuntimeError('Telegram operation failed')
        return reply['result']

    def claim(ticket, chat):
        with psycopg.connect(dsn, sslmode='verify-full', sslrootcert=ca, connect_timeout=8) as db:
            with db.cursor() as cur:
                cur.execute('select vinoteka_pairing.claim(%s::uuid,%s::bigint,%s::bigint)', (ticket, chat, chat))
                row = cur.fetchone()
        return str(row[0]) if row and row[0] else None

    def send(chat, text):
        return api('sendMessage', chat_id=chat, text=text)

    def linked(chat):
        with psycopg.connect(dsn, sslmode='verify-full', sslrootcert=ca, connect_timeout=8) as db:
            row = db.execute('select vinoteka_pairing.photo_preview_allowed(%s::bigint)', (chat,)).fetchone()
            return bool(row and row[0] is True)

    def download(file_id):
        path = api('getFile', file_id=file_id)['file_path']
        if not re.fullmatch(r'photos/[A-Za-z0-9_-]+\.jpg', path):
            raise ValueError('Unexpected Telegram photo path')
        with opener.open(f'https://api.telegram.org/file/bot{token}/{path}', timeout=15) as res:
            data = res.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError('Photo too large')
        return data

    def store(chat, request, card):
        with psycopg.connect(dsn, sslmode='verify-full', sslrootcert=ca, connect_timeout=8) as db:
            row=db.execute('select vinoteka_pairing.import_wine(%s::bigint,%s::uuid,%s::jsonb)', (chat,request,json.dumps(card))).fetchone()
            return row[0] if row else None

    def import_enabled():
        try:
            with psycopg.connect(dsn, sslmode='verify-full', sslrootcert=ca, connect_timeout=8) as db:
                row=db.execute("select pg_catalog.has_function_privilege(current_user,pg_catalog.to_regprocedure('vinoteka_pairing.import_wine(bigint,uuid,jsonb)')::oid,'EXECUTE')").fetchone()
                return bool(row and row[0])
        except psycopg.Error:
            return False

    def send_draft(uid, label, text=None):
        if import_enabled() and (button := saves.offer(uid,label)):
            api('sendMessage',chat_id=uid,text=text or render_answer(label),reply_markup={'inline_keyboard':[[{'text':'Сохранить в Винотеку','callback_data':button}]]})
        else:
            send(uid,text or render_answer(label))

    def handle_save(query):
        sender=query.get('from',{}); chat=query.get('message',{}).get('chat',{}); uid=sender.get('id'); data=query.get('data')
        if chat.get('type')!='private' or type(uid) is not int or uid<=0 or uid!=chat.get('id') or sender.get('is_bot') or not isinstance(data,str) or not re.fullmatch(r'save:[a-f0-9]{32}',data):
            return
        try:
            state=saves.confirm(uid,data,store)
            text={'added':'Добавлено в «Рекомендации».','moved':'Вино перенесено в «Мои вина».','already_saved':'Этот черновик уже сохранён.','already_tasted':'Это вино уже есть в «Моих винах».','ambiguous':'В дневнике есть похожая карточка. Проверь её в приложении.','unlinked':'Сначала привяжи Telegram.','invalid':'Проверь название, изготовителя и год.'}.get(state,'Черновик устарел. Пришли фотографии заново.')
        except Exception:
            text='Не удалось подтвердить сохранение. Попробуй нажать кнопку ещё раз.'
        api('answerCallbackQuery',callback_query_id=query['id'],text=text,show_alert=True)

    try:
        if api('getMe')['username'].casefold() != BOT.casefold() or api('getWebhookInfo').get('url'):
            raise RuntimeError('Wrong bot or active webhook')
    except Exception:
        raise SystemExit('Could not verify dedicated Telegram bot') from None
    offset = 0
    ready = False
    while True:
        try:
            updates = api('getUpdates', offset=offset, timeout=25 if ready else 0, allowed_updates=['message','callback_query'])
            if not ready:
                print('Pairing worker ready', flush=True)
                ready = True
            for update in updates:
                if 'callback_query' in update:
                    handle_save(update['callback_query']); offset=update['update_id']+1
                    continue
                message = update.get('message', {})
                if vision_key and vision_folder and message.get('photo'):
                    result = pairs.receive(message, linked, permit, download,
                        lambda front, back: recognize_pair(front, back, vision_key, vision_folder, opener.open))
                    if result:
                        uid, notice, draft = result
                        prompt = vintage.offer(message, draft or {})
                        saves.clear(uid)
                        if notice:
                            send(uid,notice)
                        else:
                            send_draft(uid,draft)
                        if prompt:
                            send(uid, prompt)
                else:
                    updated={}
                    if answer := vintage.answer(message, linked, render_answer, lambda uid,label:updated.update(label)):
                        if updated:
                            send_draft(answer[0],updated,answer[1])
                        else:
                            send(*answer)
                    else:
                        handle_message(message, claim, send)
                offset = update['update_id'] + 1
        except Exception as exc:
            print('Pairing worker retry:', type(exc).__name__, flush=True)
            time.sleep(5)


if __name__ == '__main__':
    main()
