'use strict';
const outbox=openOutbox(indexedDB);
let pendingWines=[],syncConflicts=new Set(),syncRun=null,syncTimer=0,syncDelay=4000;
let syncFailure='';
const journalOwner=()=>cloudSession?.user.id;
const canonicalJournal=row=>{
 if(!Number.isSafeInteger(row?.revision)||row.revision<0)throw Error('Не удалось открыть облачный дневник.');
 const value=row.journal;
 return {revision:row.revision,journal:{version:1,entries:decode(value),wineries:decodeWineries(value),countries:decodeCountries(value)}};
};
function updateSyncState(){
 const status=$('syncStatus');if(!status)return;
 text(status,!journalOwner()?'':syncConflicts.size?'Есть конфликт с другим устройством. Изменения сохранены здесь. Открой карточку, чтобы выбрать свою версию.':pendingWines.length?`Сохранено на устройстве · ждут синхронизации: ${pendingWines.length}${syncFailure?`. ${syncFailure}`:''}`:'');
}
function describeSyncFailure(step,error){
 const reasons=new Map([['connection','нет ответа'],['timeout','истекло время ожидания'],['body-timeout','истекло время чтения ответа'],['body','не удалось прочитать ответ']]);
 const e=error?.cause??error;
 const detail=Number.isInteger(e?.status)&&e.status>=100&&e.status<=599?`HTTP ${e.status}${typeof e.code==='string'&&/^(?:[0-9][0-9A-Z]{4}|PGRST[0-9]{3})$/.test(e.code)?` / ${e.code}`:''}`:e?.name==='VinotekaConflict'?'версия дневника изменилась':reasons.get(e?.stage)??'не удалось завершить';
 return `${step}: ${detail}.`;
}
function displayJournal(state){
 pendingWines=state.ops;
 const journal=overlayWines(state.row.journal,state.ops);
 revision=state.row.revision;entries=journal.entries;wineries=journal.wineries;countries=countryCatalog(countryRecords(entries,wineries),journal.countries);
 updateSyncState();
}
async function showCloudJournal(row,owner=journalOwner()){
 const cleanRow=canonicalJournal(row);
 let state;
 try{state=await outbox.remember(owner,cleanRow);}catch(e){if(pendingWines.length)throw e;state={row:cleanRow,ops:[]};}
 if(journalOwner()===owner)displayJournal(state);
}
async function saveAccountWine(old,entry,photos){
 if(saving)throw Error('Дождись завершения сохранения.');
 const owner=journalOwner(),resolveConflict=syncConflicts.has(entry.id);
 if(resolveConflict&&!confirm('На другом устройстве есть другая версия. Отправить изменения с этого устройства вместо неё?'))return false;
 saving=true;
 try{
  const state=await outbox.stage(owner,old,entry,photos,crypto.randomUUID(),resolveConflict);
  if(journalOwner()!==owner)return false;
  syncConflicts.delete(entry.id);displayJournal(state);scheduleSync(0);return true;
 }catch(e){if(e.name==='VinotekaLocalConflict')throw e;throw Error('Не удалось сохранить карточку на устройстве. Не закрывай форму: проверь, есть ли свободное место.');}
 finally{saving=false;}
}
function scheduleSync(delay=syncDelay){
 if(!journalOwner()||!pendingWines.length)return;
 clearTimeout(syncTimer);syncTimer=setTimeout(()=>void syncPending(),delay);
}
function pauseJournalSync(){clearTimeout(syncTimer);pendingWines=[];syncConflicts.clear();syncDelay=4000;syncFailure='';}
function syncPending(){
 const owner=journalOwner();if(!owner||!pendingWines.length)return Promise.resolve(false);
 if(syncRun)return syncRun;
 let step='Запуск синхронизации';
 const work=async()=>{
  if(journalOwner()!==owner||saving)return false;
  const conflicts=new Set();let completed=0;
  step='Обновление сессии';
  const session=await activeSession();if(session.user.id!==owner||journalOwner()!==owner)return false;
  step='Чтение дневника';
  let row=canonicalJournal(await cloud.readJournal(session));
  if(journalOwner()!==owner)return false;
  step='Локальная очередь';
  const state=await outbox.remember(owner,row);
  row=state.row;
  for(const op of state.ops){
   if(journalOwner()!==owner)return false;
   let result=mergeWine(row.journal,op);
   if(result.state==='conflict'){conflicts.add(op.next.id);continue;}
   if(result.state==='write'){
    for(const id of pendingPhotoIds(op)){
     step='Чтение локального фото';
     const blob=await outbox.photo(owner,id);
     if(!blob)throw Error('Фото ещё не доступно в локальном хранилище.');
     if(journalOwner()!==owner)return false;
     step='Загрузка фото';
     await cloud.writePhoto(session,id,blob,true);if(journalOwner()!==owner)return false;
    }
    step='Запись дневника';
    const journal=result.journal;
    journal.countries=countryCatalog(countryRecords(journal.entries,journal.wineries),[...journal.countries,...countries]);
    row=canonicalJournal(await cloud.writeJournal(session,row.revision,journal));
   }
   step='Подтверждение локальной очереди';
   await outbox.ack(owner,op,row);completed++;
  }
  const latest=await outbox.read(owner);
  if(journalOwner()!==owner)return false;
  syncFailure='';syncConflicts=conflicts;displayJournal(latest);render();
  if(completed&&!latest.ops.length)say('Изменения отправлены в облако.');
  return true;
 };
 const start=()=>navigator.locks?.request?navigator.locks.request(`vinoteka-outbox:${owner}`,work):work();
 syncRun=Promise.resolve().then(start).then(ok=>{if(ok)syncDelay=4000;return ok;},error=>{
  if(journalOwner()===owner){syncDelay=Math.min(syncDelay*2,60000);syncFailure=describeSyncFailure(step,error);updateSyncState();}
  return false;
 }).finally(()=>{syncRun=null;if(pendingWines.some(op=>!syncConflicts.has(op.next.id)))scheduleSync();});
 return syncRun;
}
window.addEventListener('online',()=>scheduleSync(0));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')scheduleSync(0);});
