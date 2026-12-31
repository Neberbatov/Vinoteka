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
        send(chat, f'Код привязки «Винотеки»:\n\n{code}\n\nВставь его в приложении, где начал привязку. Никому не пересылай код.')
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
    opener = build_opener(NoRedirect())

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

    try:
        if api('getMe')['username'].casefold() != BOT.casefold() or api('getWebhookInfo').get('url'):
            raise RuntimeError('Wrong bot or active webhook')
    except Exception:
        raise SystemExit('Could not verify dedicated Telegram bot') from None
    offset = 0
    ready = False
    while True:
        try:
            updates = api('getUpdates', offset=offset, timeout=25 if ready else 0, allowed_updates=['message'])
            if not ready:
                print('Pairing worker ready', flush=True)
                ready = True
            for update in updates:
                handle_message(update.get('message', {}), claim, send)
                offset = update['update_id'] + 1
        except Exception as exc:
            print('Pairing worker retry:', type(exc).__name__, flush=True)
            time.sleep(5)


if __name__ == '__main__':
    main()
