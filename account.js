'use strict';
const cloud=createVinotekaCloud(vinotekaCloudConfig);
let refreshing=null;
async function activeSession(){
 const current=cloudSession;if(!current)throw Error('Сначала войди в аккаунт.');
 if(!current.expires_at||current.expires_at>Date.now()/1000+60)return current;
 refreshing??=cloud.refresh(current.refresh_token).finally(()=>{refreshing=null;});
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
function initAccount(){
 const dialog=$('accountDialog'),emailForm=$('emailForm'),codeForm=$('codeForm'),close=$('closeAccount'),codeInput=codeForm.elements.code;let email='',busy=false,delivery=null,pendingSession=null;
 const message=value=>text($('accountStatus'),value);
 function state(){emailForm.hidden=!!cloudSession||!!email;codeForm.hidden=!!cloudSession||!email;const label=codeInput.closest?.('label'),submit=codeForm.querySelector?.('[type=submit]');if(label)label.hidden=!!pendingSession;codeInput.required=!pendingSession;if(submit)text(submit,pendingSession?'Повторить открытие дневника':'Войти по коду');$('signedIn').hidden=!cloudSession;text($('account'),cloudSession?'Аккаунт':'Войти');text($('accountEmail'),cloudSession?.user?.email??email);}
 async function perform(action,onError){if(busy)return;busy=true;const buttons=[...dialog.querySelectorAll('button')].filter(b=>b!==close);buttons.forEach(b=>b.disabled=true);try{await action();}catch(e){message(onError(e));}finally{busy=false;buttons.forEach(b=>b.disabled=false);}}
 $('account').onclick=()=>{state();dialog.showModal();};close.onclick=()=>dialog.close();
 $('changeEmail').onclick=()=>{delivery=null;pendingSession=null;email='';codeForm.reset();message('');state();};
 emailForm.onsubmit=e=>{e.preventDefault();if(busy||email||cloudSession)return;
  const attempt={address:emailForm.elements.email.value.trim()};if(!attempt.address)return;
  email=attempt.address;delivery=attempt;state();message('Запрашиваем код. Как только письмо придёт, введи код здесь.');
  const update=value=>{if(delivery===attempt&&!busy&&!cloudSession)message(value);};
  void cloud.sendCode(attempt.address).then(()=>update('Проверь почту и введи код из письма.'),()=>update('Не удалось подтвердить отправку. Если письмо пришло, введи код. Если нет, вернись к адресу и повтори запрос.'));
 };
 codeForm.onsubmit=e=>{e.preventDefault();void perform(async()=>{
  delivery=null;
  if(!pendingSession){
   message('Проверяем код…');let session;
   try{session=await cloud.verifyCode(email,codeInput.value.trim());}catch(e){if(e.code==='otp_expired')throw Error('Код истёк или недействителен. Запроси свежий код.');throw Error(accountIssue(e,'Не удалось проверить код','verify'));}
   if(!session?.user?.id||!session?.access_token)throw Error('Сервер подтвердил код, но не вернул данные для входа (verify: формат ответа).');
   pendingSession=session;codeForm.reset();state();
  }
  const session=pendingSession;message('Код принят. Открываем дневник…');
  try{const row=await cloud.readJournal(session)??await cloud.createJournal(session);showCloudJournal(row);}catch(e){if(e.status===401){pendingSession=null;state();throw Error('Вход истёк. Запроси свежий код.');}throw Error(accountIssue(e,'Код принят, но дневник не открылся. Новый код не нужен','journal-format'));}
  cloudSession=session;pendingSession=null;tab='tasted';$('filterForm').reset();$('search').value='';state();message('');render();say('Открыт облачный дневник. Локальные записи не перенесены.');dialog.close();
 },e=>e.message);};
 $('syncJournal').onclick=()=>void perform(async()=>{if(saving)throw Error('Дождись завершения сохранения.');showCloudJournal(await cloud.readJournal(await activeSession()));render();message('Дневник обновлён.');},e=>e.message||'Не удалось обновить дневник.');
 $('signOut').onclick=()=>void perform(async()=>{if(saving)throw Error('Дождись завершения сохранения.');const session=cloudSession;cloudSession=null;entries=[];wineries=[];countries=[];revision=0;storageOk=true;email='';emailForm.reset();codeForm.reset();$('detailBody').replaceChildren();text(detailTitle,'');form.reset();wineryForm.reset();$('filterForm').reset();$('search').value='';$('winerySearch').value='';$('wineryList').replaceChildren();$('list').replaceChildren();tab='tasted';load();render();state();say('Открыт локальный дневник.');dialog.close();if(session)await cloud.signOut(session).catch(()=>{});},e=>e.message);
 state();
}
