"""Dedicated Telegram poller. Requires a login limited to vinoteka_pairing.claim."""
import json
import os
import re
import time
from urllib.request import build_opener, HTTPRedirectHandler, Request

if __package__:
    from .telegram_preview import render_draft
else:
    from telegram_preview import render_draft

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


def draft_message(label, enrich):
    try:
        text = render_draft(label, enrich(dict(label)))
    except Exception:
        text = render_draft(label)
    return {'text': text}


def main():
    token = os.environ.get('VINOTEKA_TELEGRAM_BOT_TOKEN', '')
    dsn = os.environ.get('VINOTEKA_PAIRING_DATABASE_URL')
    ca = os.environ.get('VINOTEKA_PAIRING_CA')
    if not dsn or not ca or not re.fullmatch(r'[0-9]+:[A-Za-z0-9_-]+', token):
        raise SystemExit('Missing dedicated pairing configuration')
    import psycopg
    from telegram_preview import MAX_BYTES, recognize_pair, recognize_with_detail
    from telegram_label_pair import ASK, SKIP, LabelPair
    from telegram_vintage import VintagePrompts, private_id
    from telegram_save import SaveDrafts, text_draft
    from grape_dictionary import database_lookup
    from wine_web import enrich_wine
    opener = build_opener(NoRedirect())
    vision_key = os.environ.get('VINOTEKA_YANDEX_API_KEY')
    vision_folder = os.environ.get('VINOTEKA_YANDEX_FOLDER_ID')
    attempts = []
    pairs = LabelPair(grape_lookup=database_lookup(lambda: psycopg.connect(
        dsn, sslmode='verify-full', sslrootcert=ca, connect_timeout=3)))
    vintage = VintagePrompts()
    saves = SaveDrafts()
    brand_prompts = {}

    def lookup(label):
        return enrich_wine(label, vision_key, vision_folder, trusted_sources={})

    def render_answer(label):
        if label.get('_manual_text'):
            fields = (('name','Название'),('brand','Бренд'),('producer','Производитель'),('vintage','Год урожая'),
                      ('country','Страна'),('region','Регион'),('grape','Сорт'),('style','Тип'),('abv','Крепость'))
            return {'text':'Черновик · введено вручную\n'+'\n'.join(f'{title}: {label[key]}' for key,title in fields if label.get(key))+'\nНе сохранён.'}
        evidence={key:value for key,value in label.items() if not key.startswith('_')}
        return draft_message(evidence, lookup)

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

    def send_draft(uid, label, message=None):
        now = time.monotonic()
        for chat, (expiry, _) in list(brand_prompts.items()):
            if expiry <= now:
                brand_prompts.pop(chat)
        brand_prompts.pop(uid, None)
        params = message if message is not None else render_answer(label)
        if label.get('_telegram_source') and import_enabled():
            if button := saves.offer(uid,label):
                params = {**params, 'reply_markup': {'inline_keyboard': [[{'text': 'Сохранить в Винотеку', 'callback_data': button}]]}}
            elif (len(brand_prompts)<500 and label.get('name') and not (label.get('brand') or label.get('producer'))
                  and re.fullmatch(r'(?:18|19|20)[0-9]{2}',label.get('vintage') or '')):
                brand_prompts[uid] = (now+900, dict(label))
                params = {**params, 'text': params['text']+'\n\nЧтобы сохранить, укажи бренд: /brand Название бренда'}
        api('sendMessage', chat_id=uid, **params)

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

    def finish_photo_draft(uid, message, draft):
        prompt = vintage.offer(message, draft)
        saves.clear(uid)
        send_draft(uid, draft)
        if prompt:
            send(uid, prompt)

    def handle_skip(query):
        message = {'chat': query.get('message', {}).get('chat', {}), 'from': query.get('from', {})}
        uid = private_id(message)
        if uid is None or not vision_key or not vision_folder:
            return
        acknowledged = False
        def acknowledge():
            nonlocal acknowledged
            api('answerCallbackQuery',callback_query_id=query['id'],text='Разбираю лицевую этикетку…')
            acknowledged = True
        notice, draft = pairs.skip_back(uid, query['data'], linked, permit, download,
            lambda photo: recognize_with_detail(photo, vision_key, vision_folder, opener.open, front_only=True), acknowledge)
        if not acknowledged:
            api('answerCallbackQuery',callback_query_id=query['id'],text=notice or 'Запрос недоступен.',show_alert=True)
        elif notice:
            send(uid, notice)
        elif draft:
            finish_photo_draft(uid, message, draft)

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
                    query = update['callback_query']
                    data = query.get('data')
                    if isinstance(data, str) and data.startswith(SKIP):
                        handle_skip(query)
                    else:
                        handle_save(query)
                    offset=update['update_id']+1
                    continue
                message = update.get('message', {})
                mid=message.get('message_id')
                if vision_key and vision_folder and message.get('photo'):
                    result = pairs.receive(message, linked, permit, download,
                        lambda front, back: recognize_pair(front, back, vision_key, vision_folder, opener.open))
                    if result:
                        uid, notice, draft = result
                        if draft and type(mid) is int and mid>0:
                            group=message.get('media_group_id')
                            draft['_telegram_source']=f'album:{group}' if isinstance(group,str) and group else f'photo:{mid}'
                        if notice:
                            vintage.offer(message, {})
                            saves.clear(uid)
                            brand_prompts.pop(uid, None)
                            if notice == ASK and (button := pairs.skip_button(uid)):
                                api('sendMessage', chat_id=uid, text=notice,
                                    reply_markup={'inline_keyboard': [[{'text': 'Нет фото', 'callback_data': button}]]})
                            else:
                                send(uid,notice)
                        elif draft:
                            finish_photo_draft(uid, message, draft)
                elif isinstance(raw:=message.get('text'),str) and re.match(r'^/brand(?:\s|$)',raw,re.I):
                    uid=private_id(message)
                    if uid is not None:
                        current=brand_prompts.get(uid)
                        brand=raw[6:].strip()
                        if not current or current[0]<=time.monotonic() or not linked(uid):
                            brand_prompts.pop(uid,None)
                            send(uid,'Нет активного черновика для уточнения бренда. Пришли фото заново.')
                        elif not brand or len(brand)>120 or any(not c.isprintable() for c in brand):
                            send(uid,'Введи бренд одной строкой: /brand Название бренда')
                        else:
                            send_draft(uid,{**current[1], 'brand':brand, 'manual_brand':True})
                elif isinstance(raw,str) and re.match(r'^/wine(?:\s|$)',raw,re.I):
                    uid=private_id(message)
                    if uid is not None and type(mid) is int and mid>0:
                        if not linked(uid):
                            send(uid,'Сначала привяжи Telegram в аккаунте «Винотеки».')
                        elif (draft:=text_draft(raw)) is None:
                            send(uid,'Пришли одним сообщением:\n/wine\nНазвание: Саперави\nПроизводитель: Название винодельни\nГод: 2022\nЕсли год неизвестен, не добавляй строку с годом.')
                        else:
                            saves.clear(uid)
                            draft['_telegram_source']=f'text:{mid}'
                            prompt=vintage.offer(message,draft)
                            send_draft(uid,draft)
                            if prompt: send(uid,prompt)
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
