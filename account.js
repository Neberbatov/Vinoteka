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
 let renewed;try{renewed=await refreshing;}catch{throw Error('Не удалось продлить вход. Проверь интернет или войди заново.');}
 if(cloudSession!==current&&cloudSession!==renewed||renewed?.user?.id!==current.user.id)throw Error('Сессия изменилась. Войди заново.');
 cloudSession=renewed;return renewed;
}
function showCloudJournal(row){
 if(!Number.isSafeInteger(row?.revision)||row.revision<0)throw Error('Не удалось открыть облачный дневник.');
 const wines=decode(row.journal),makers=decodeWineries(row.journal),known=decodeCountries(row.journal);
 revision=row.revision;entries=wines;wineries=makers;countries=countryCatalog(countryRecords(wines,makers),known);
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
 for(const e of newLocalWines(existing,local))next.push({...e,photoId:await copyPhoto(e.id)});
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
 $('account').onclick=()=>{state();importOffer();dialog.showModal();if(!cloudSession&&!email)restore();};close.onclick=()=>dialog.close();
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
  try{const row=await cloud.readJournal(session)??await cloud.createJournal(session);openJournal(session,row,true);}catch(e){if(e.status===401){pendingSession=null;writeAccountKey(sessionKey,null);state();throw Error('Вход истёк. Запроси свежий код.');}throw Error(accountIssue(e,'Код принят, но дневник не открылся. Новый код не нужен','journal-format'));}
 },e=>e.message);};
 $('syncJournal').onclick=()=>void perform(async()=>{if(saving)throw Error('Дождись завершения сохранения.');showCloudJournal(await cloud.readJournal(await activeSession()));render();importOffer();message('Дневник обновлён.');},e=>e.message||'Не удалось обновить дневник.');
 importButton.onclick=()=>void perform(async()=>{
  if(!cloudSession||saving)throw Error('Дождись завершения сохранения.');
  if(!$('accountDialog').open)return;
  const count=importOffer();if(!count)return;
  if(!confirm(`Скопировать локальные вина (${count}) в этот аккаунт? На устройстве они останутся.`))return;
  saving=true;message('Копируем локальные вина…');
  try{
   const session=await activeSession();showCloudJournal(await cloud.readJournal(session));
   const local=localWines(),before=entries.length;
   const next=await planLocalImport(entries,local,async id=>{const photo=await photoOp('readonly',store=>store.get(id));if(!photo)return '';const photoId=crypto.randomUUID();await cloud.writePhoto(session,photoId,photo);return photoId;});
   if(next.length!==before){
    const known=countryCatalog(countryRecords(next,wineries),countries);
    const result=await cloud.writeJournal(session,revision,{version:1,entries:next,wineries,countries:known});
    showCloudJournal(result);if(next.slice(before).every(e=>e.status==='wish'))tab='wish';
   }
   render();importOffer();message(next.length===before?'Все локальные вина уже есть в аккаунте.':`Добавлено вин: ${next.length-before}. Локальные копии сохранены.`);
  }finally{saving=false;}
 },()=> 'Не удалось завершить копирование. Локальные вина остались на устройстве. Можно повторить.');
 $('signOut').onclick=()=>void perform(async()=>{if(saving)throw Error('Дождись завершения сохранения.');const session=cloudSession;writeAccountKey(sessionKey,null);cloudSession=null;entries=[];wineries=[];countries=[];revision=0;storageOk=true;email='';emailForm.reset();emailForm.elements.email.value=readAccountKey(emailKey)??'';codeForm.reset();$('detailBody').replaceChildren();text(detailTitle,'');form.reset();wineryForm.reset();$('filterForm').reset();$('search').value='';$('winerySearch').value='';$('wineryList').replaceChildren();$('list').replaceChildren();tab='tasted';load();render();state();say('Открыт локальный дневник.');dialog.close();if(session)await cloud.signOut(session).catch(()=>{});},e=>e.message);
 function openJournal(session,row,interactive){
  showCloudJournal(row);cloudSession=session;pendingSession=null;tab='tasted';$('filterForm').reset();$('search').value='';state();message('');render();
  if(importOffer()){message('На устройстве есть вина, которых нет в аккаунте. Скопировать их?');say('Локальные вина можно добавить через «Аккаунт».');}
  else{say('Открыт облачный дневник.');if(interactive)dialog.close();}
 }
 function restore(){
  const saved=rememberedSession();if(!saved||busy||cloudSession||email)return;
  void perform(async()=>{
   message('Восстанавливаем вход…');
   const session=saved.expires_at>Date.now()/1000+60?saved:await renewSession(saved);
   const row=await cloud.readJournal(session)??await cloud.createJournal(session);
   if(rememberedSession()?.user.id!==session.user.id)return;
   if($('editor').open||$('wineryEditor').open||saving)throw Error('Восстановление отложено. Закрой редактор и открой «Войти».');
   openJournal(session,row,false);
  },e=>{if(expiredRefresh(e)){const current=rememberedSession();if(current?.refresh_token===saved.refresh_token||current?.user.id===saved.user.id)writeAccountKey(sessionKey,null);return 'Сессия истекла. Войди по коду.';}return 'Не удалось восстановить вход. Открой «Войти», чтобы повторить.';});
 }
 state();restore();
}
