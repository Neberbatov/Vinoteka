'use strict';
const cloud=createVinotekaCloud(vinotekaCloudConfig);
let refreshing=null;
const sessionKey='vinoteka-auth-v1', emailKey='vinoteka-email';
function readAccountKey(key){try{return localStorage.getItem(key);}catch{return null;}}
function writeAccountKey(key,value){try{if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);}catch{}}
function rememberedSession(){try{const s=JSON.parse(readAccountKey(sessionKey));return s?.user?.id&&s.access_token&&s.refresh_token&&Number.isFinite(s.expires_at)?s:null;}catch{return null;}}
function rememberSession(s){if(s?.refresh_token&&Number.isFinite(s.expires_at))writeAccountKey(sessionKey,JSON.stringify({access_token:s.access_token,refresh_token:s.refresh_token,expires_at:s.expires_at,user:{id:s.user.id,email:s.user.email}}));}
function expiredRefresh(e){return ['refresh_token_not_found','refresh_token_already_used','session_not_found','session_expired','bad_jwt'].includes(e?.code)||e?.status===401;}
async function renewSession(current){
 const renew=async()=>{
  const saved=rememberedSession();
  if(saved?.user.id===current.user.id&&saved.refresh_token!==current.refresh_token&&saved.expires_at>Date.now()/1000+60)return saved;
  const result=await cloud.refresh(current.refresh_token);
  if(result?.user?.id!==current.user.id||!result.access_token||!result.refresh_token||!Number.isFinite(result.expires_at))throw Error('Не удалось продлить вход.');
  const latest=rememberedSession();if(latest?.user.id===current.user.id)rememberSession(result);
  return result;
 };
 return globalThis.navigator?.locks?.request?navigator.locks.request('vinoteka-refresh',renew):renew();
}
async function activeSession(){
 const current=cloudSession;if(!current)throw Error('Сначала войди в аккаунт.');
 if(!current.expires_at||current.expires_at>Date.now()/1000+60)return current;
 refreshing??=renewSession(current).finally(()=>{refreshing=null;});
 let renewed;try{renewed=await refreshing;}catch(cause){throw Error('Не удалось продлить вход. Проверь интернет или войди заново.',{cause});}
 if(cloudSession!==current&&cloudSession!==renewed||renewed?.user?.id!==current.user.id)throw Error('Сессия изменилась. Войди заново.');
 cloudSession=renewed;return renewed;
}
function accountIssue(e,fallback,operation='response'){
 const reasons={connection:'ошибка соединения',timeout:'истекло время ожидания',body:'не удалось прочитать ответ','body-timeout':'истекло время чтения ответа',http:'сервер отклонил запрос',format:'неожиданный формат данных'};
 return `${fallback} (${e.operation??operation}: ${reasons[e.stage]??reasons.format}${Number.isInteger(e.status)?`, HTTP ${e.status}`:''}).`;
}
const importIdentity=e=>JSON.stringify([e.name,e.winery,e.year].map(v=>(v??'').trim().replace(/\s+/g,' ').toLowerCase()));
function newLocalWines(existing,local){
 const ids=new Set(existing.map(e=>e.id)),wines=new Set(existing.map(importIdentity));
 return local.filter(e=>{const identity=importIdentity(e);if(ids.has(e.id)||wines.has(identity))return false;ids.add(e.id);wines.add(identity);return true;});
}
async function planLocalImport(existing,local,copyPhoto){
 const next=[...existing];
 for(const e of newLocalWines(existing,local)){
  const photoIds=[];
  for(const id of winePhotoRefs(e)){const copied=await copyPhoto(id);if(copied)photoIds.push(copied);}
  next.push({...e,photoIds,photoId:photoIds[0]??''});
 }
 return next;
}
function localWines(){try{const raw=localStorage.getItem(key);return raw?decode(JSON.parse(raw)):[];}catch{return [];}}
function initAccount(){
 const dialog=$('accountDialog'),emailForm=$('emailForm'),codeForm=$('codeForm'),close=$('closeAccount'),codeInput=codeForm.elements.code;let email='',busy=false,delivery=null,pendingSession=null;
 const message=value=>text($('accountStatus'),value);
 const importButton=$('copyLocalWines');
 function importOffer(){const count=cloudSession?newLocalWines(entries,localWines()).length:0;importButton.hidden=!count;text(importButton,`Добавить локальные вина в аккаунт (${count})`);return count;}
 if(readAccountKey(emailKey))emailForm.elements.email.value=readAccountKey(emailKey);
 function state(){emailForm.hidden=!!cloudSession||!!email;codeForm.hidden=!!cloudSession||!email;const label=codeInput.closest?.('label'),submit=codeForm.querySelector?.('[type=submit]');if(label)label.hidden=!!pendingSession;codeInput.required=!pendingSession;if(submit)text(submit,pendingSession?'Повторить открытие дневника':'Войти по коду');$('signedIn').hidden=!cloudSession;text($('account'),cloudSession?'Аккаунт':'Войти');text($('accountEmail'),cloudSession?.user?.email??email);}
 async function perform(action,onError){if(busy)return;busy=true;const buttons=[...dialog.querySelectorAll('button')].filter(b=>b!==close);buttons.forEach(b=>b.disabled=true);try{await action();}catch(e){message(onError(e));}finally{busy=false;buttons.forEach(b=>b.disabled=false);}}
 const tg=$('telegramPairing'), tgStatus=$('telegramPairStatus'), tgStart=$('telegramPairStart'), tgUnlink=$('telegramPairUnlink'), tgConfirm=$('telegramPairConfirm'), tgCode=$('telegramPairCode'), tgLink=$('telegramPairLink');
 const tgUuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
 const tgReset=()=>{tgConfirm.hidden=true;tgCode.value='';tgLink.removeAttribute('href');};
 const tgLinked=linked=>{tgStart.hidden=linked;tgUnlink.hidden=!linked;text(tgStatus,linked?'Telegram привязан.':'Telegram не привязан.');};
 const tgAction=fn=>void perform(async()=>{if(!cloudSession||!dialog.open)return;try{await fn(await activeSession());}catch{text(tgStatus,'Не удалось выполнить привязку. Проверь интернет и повтори.');}},e=>e.message);
 const tgRefresh=()=>tgAction(async session=>{const linked=await cloud.telegramStatus(session);if(typeof linked!=='boolean')throw Error();tgLinked(linked);});
 tg.ontoggle=()=>{if(tg.open)tgRefresh();};
 tgStart.onclick=()=>tgAction(async session=>{tgReset();const ticket=await cloud.telegramStart(session);if(typeof ticket!=='string'||!tgUuid.test(ticket))throw Error();tgLink.href='https://t.me/Vinoteka_byDK_bot?start='+ticket;tgConfirm.hidden=false;text(tgStatus,'Открой бота и нажми «Старт». Ссылка действует 5 минут.');});
 $('telegramPairSave').onclick=()=>tgAction(async session=>{const code=tgCode.value.trim();if(!tgUuid.test(code)){text(tgStatus,'Вставь код привязки из сообщения бота целиком.');return;}const linked=await cloud.telegramConfirm(session,code);if(linked!==true){text(tgStatus,'Код не подошёл или истёк. Проверь код либо начни привязку заново.');return;}tgReset();tgLinked(true);});
 tgUnlink.onclick=()=>{if(confirm('Отвязать Telegram от этого аккаунта?'))tgAction(async session=>{await cloud.telegramUnlink(session);tgReset();tgLinked(false);});};
 $('account').onclick=()=>{state();importOffer();dialog.showModal();if(tg.open)tgRefresh();if(!cloudSession&&!email)restore();};close.onclick=()=>dialog.close();
 $('changeEmail').onclick=()=>{delivery=null;pendingSession=null;email='';codeForm.reset();message('');state();};
 emailForm.onsubmit=e=>{e.preventDefault();if(busy||email||cloudSession)return;
  const attempt={address:emailForm.elements.email.value.trim()};if(!attempt.address)return;
  email=attempt.address;writeAccountKey(emailKey,email);delivery=attempt;state();message('Запрашиваем код. Как только письмо придёт, введи код здесь.');
  const update=value=>{if(delivery===attempt&&!busy&&!cloudSession)message(value);};
  void cloud.sendCode(attempt.address).then(()=>update('Проверь почту и введи код из письма.'),()=>update('Не удалось подтвердить отправку. Если письмо пришло, введи код. Если нет, вернись к адресу и повтори запрос.'));
 };
 codeForm.onsubmit=e=>{e.preventDefault();void perform(async()=>{
  delivery=null;
  if(!pendingSession){
   message('Проверяем код…');let session;
   try{session=await cloud.verifyCode(email,codeInput.value.trim());}catch(e){if(e.code==='otp_expired')throw Error('Код истёк или недействителен. Запроси свежий код.');throw Error(accountIssue(e,'Не удалось проверить код','verify'));}
   if(!session?.user?.id||!session?.access_token)throw Error('Сервер подтвердил код, но не вернул данные для входа (verify: формат ответа).');
   pendingSession=session;rememberSession(session);codeForm.reset();state();
  }
  const session=pendingSession;message('Код принят. Открываем дневник…');
  try{const row=await cloud.readJournal(session)??await cloud.createJournal(session);await openJournal(session,row,true);}catch(e){if(e.status===401){pendingSession=null;writeAccountKey(sessionKey,null);state();throw Error('Вход истёк. Запроси свежий код.');}throw Error(accountIssue(e,'Код принят, но дневник не открылся. Новый код не нужен','journal-format'));}
 },e=>e.message);};
 $('syncJournal').onclick=()=>void perform(async()=>{if(saving)throw Error('Дождись завершения сохранения.');if(pendingWines.length){await syncPending();importOffer();const detail=syncFailure||(syncConflicts.size?'Есть конфликт с другим устройством. Открой карточку, чтобы выбрать свою версию.':'Карточка ещё ждёт отправки.');message(pendingWines.length?`Изменения сохранены на устройстве. ${detail}`:'Дневник синхронизирован.');return;}const session=await activeSession();await showCloudJournal(await cloud.readJournal(session),session.user.id);render();importOffer();message('Дневник обновлён.');},e=>e.message||'Не удалось обновить дневник.');
 importButton.onclick=()=>void perform(async()=>{
  if(!cloudSession||saving)throw Error('Дождись завершения сохранения.');
  if(pendingWines.length)throw Error('Сначала дождись синхронизации карточек.');
  if(!$('accountDialog').open)return;
  const count=importOffer();if(!count)return;
  if(!confirm(`Скопировать локальные вина (${count}) в этот аккаунт? На устройстве они останутся.`))return;
  saving=true;message('Копируем локальные вина…');
  try{
   const session=await activeSession(),row=canonicalJournal(await cloud.readJournal(session)),remote=row.journal;
   const local=localWines(),before=remote.entries.length;
   const next=await planLocalImport(remote.entries,local,async id=>{const photo=await localPhoto(id);if(!photo)return '';const photoId=crypto.randomUUID();await cloud.writePhoto(session,photoId,photo);return photoId;});
   if(next.length!==before){
    const known=countryCatalog(countryRecords(next,remote.wineries),remote.countries);
    const result=await cloud.writeJournal(session,row.revision,{version:1,entries:next,wineries:remote.wineries,countries:known});
    await showCloudJournal(result,session.user.id);if(next.slice(before).every(e=>e.status==='wish'))tab='wish';
   }
   render();importOffer();message(next.length===before?'Все локальные вина уже есть в аккаунте.':`Добавлено вин: ${next.length-before}. Локальные копии сохранены.`);
  }finally{saving=false;}
 },()=> 'Не удалось завершить копирование. Локальные вина остались на устройстве. Можно повторить.');
 $('signOut').onclick=()=>void perform(async()=>{if(saving)throw Error('Дождись завершения сохранения.');const session=cloudSession;writeAccountKey(sessionKey,null);cloudSession=null;tgReset();tg.open=false;tgLinked(false);pauseJournalSync();updateSyncState();entries=[];wineries=[];countries=[];revision=0;storageOk=true;email='';emailForm.reset();emailForm.elements.email.value=readAccountKey(emailKey)??'';codeForm.reset();$('detailBody').replaceChildren();text(detailTitle,'');form.reset();wineryForm.reset();$('filterForm').reset();$('winerySearch').value='';$('wineryList').replaceChildren();$('list').replaceChildren();tab='tasted';load();render();state();say('Открыт локальный дневник.');dialog.close();if(session)await cloud.signOut(session).catch(()=>{});},e=>e.message);
 async function openJournal(session,row,interactive,snapshot){
  const owner=session.user.id;
  const cleanRow=canonicalJournal(row);
  const model=snapshot??await outbox.remember(owner,cleanRow).catch(()=>({row:cleanRow,ops:[]}));
  if(!interactive&&(rememberedSession()?.user.id!==owner||$('editor').open||$('wineryEditor').open||saving))throw Error('Восстановление отложено. Закрой редактор и открой «Войти».');
  cloudSession=session;pendingSession=null;pauseJournalSync();displayJournal(model);scheduleSync(0);tab='tasted';$('filterForm').reset();state();message('');render();
  if(importOffer()){message('На устройстве есть вина, которых нет в аккаунте. Скопировать их?');say('Локальные вина можно добавить через «Аккаунт».');}
  else{say('Открыт облачный дневник.');if(interactive)dialog.close();}
 }
 function restore(){
  const saved=rememberedSession();if(!saved||busy||cloudSession||email)return;
  void perform(async()=>{
   message('Восстанавливаем вход…');
   const cached=await outbox.read(saved.user.id).catch(()=>null);
   if(cached?.row){
    await openJournal(saved,cached.row,false,cached);
    if(!cached.ops.length){
     try{const session=await activeSession();const row=await cloud.readJournal(session);if(row&&journalOwner()===saved.user.id)await showCloudJournal(row,saved.user.id);if(!editor.open&&!wineryEditor.open)render();}
     catch{message('Открыта копия дневника на устройстве.');}
    }
    return;
   }
   const session=saved.expires_at>Date.now()/1000+60?saved:await renewSession(saved);
   const row=await cloud.readJournal(session)??await cloud.createJournal(session);
   await openJournal(session,row,false);
  },e=>{if(expiredRefresh(e)){const current=rememberedSession();if(current?.refresh_token===saved.refresh_token||current?.user.id===saved.user.id)writeAccountKey(sessionKey,null);return 'Сессия истекла. Войди по коду.';}return 'Не удалось восстановить вход. Открой «Войти», чтобы повторить.';});
 }
 state();restore();
}
