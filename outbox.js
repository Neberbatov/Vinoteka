'use strict';
(() => {
 const same=(a,b)=>a===b||!!(a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]));
 function stageWine(previous,token,base,next,photo){
  if(previous&&!same(previous.next,base))throw Object.assign(Error('Карточка уже изменена в другой вкладке. Скопируй свои правки перед закрытием формы.'),{name:'VinotekaLocalConflict'});
  return {token,base:previous?previous.base:(base??null),next,photo:photo??previous?.photo??null,prior:previous?[...previous.prior,previous.next].slice(-8):[]};
 }
 function overlayWines(journal,ops){
  const edits=new Map(ops.map(op=>[op.next.id,op.next]));
  const entries=journal.entries.map(e=>{const next=edits.get(e.id);edits.delete(e.id);return next??e;});
  return {...journal,entries:[...[...edits.values()].reverse(),...entries]};
 }
 function mergeWine(journal,op){
  const current=journal.entries.find(e=>e.id===op.next.id)??null;
  if(same(current,op.next))return {state:'done',journal};
  if(!same(current,op.base)&&!op.prior.some(entry=>same(entry,current)))return {state:'conflict'};
  return {state:'write',journal:overlayWines(journal,[op])};
 }
 function ackWine(current,attempt){
  if(!current||current.token===attempt.token)return null;
  if(current.prior.some(entry=>same(entry,attempt.next)))return {...current,base:attempt.next,prior:current.prior.filter(entry=>!same(entry,attempt.next))};
  return current;
 }
 function openOutbox(indexedDB){
  let opening;
  function database(){
   opening??=new Promise((resolve,reject)=>{
    const request=indexedDB.open('vinoteka-cloud-outbox',1);
    request.onupgradeneeded=()=>{request.result.createObjectStore('accounts');request.result.createObjectStore('photos');};
    request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>{db.close();opening=null;};resolve(db);};
    request.onerror=()=>reject(request.error);
   }).catch(e=>{opening=null;throw e;});
   return opening;
  }
  async function access(owner,change,photoId){
   const db=await database();
   return new Promise((resolve,reject)=>{
    const tx=db.transaction(['accounts','photos'],change?'readwrite':'readonly');
    const accounts=tx.objectStore('accounts'),photos=tx.objectStore('photos');
    const read=photoId?photos.get([owner,photoId]):accounts.get(owner);
    let value,error;
    read.onsuccess=()=>{try{
     value=photoId?read.result:(read.result??{row:null,ops:[]});
     if(change){change(value,photos);accounts.put(value,owner);}
    }catch(e){error=e;tx.abort();}};
    tx.oncomplete=()=>resolve(value);tx.onabort=()=>reject(error??tx.error??Error('Локальное сохранение прервано.'));
   });
  }
  const storeRow=(state,row)=>{if(!state.row||state.row.revision<=row.revision)state.row=row;};
  return {
   read:owner=>access(owner),photo:(owner,id)=>access(owner,null,id),cachePhoto:(owner,id,blob)=>access(owner,(_state,photos)=>photos.put(blob,[owner,id])),remember:(owner,row)=>access(owner,state=>storeRow(state,row)),
   stage:(owner,base,next,photo,token,resolveConflict=false)=>access(owner,(state,photos)=>{
    if(!state.row)throw Error('Локальная копия дневника недоступна.');
    const at=state.ops.findIndex(op=>op.next.id===next.id),previous=state.ops[at];
    const op=stageWine(previous,token,base,next,photo?true:undefined);
    if(resolveConflict){op.base=state.row?.journal.entries.find(entry=>entry.id===next.id)??null;op.prior=[];}
    if(at<0)state.ops.push(op);else state.ops[at]=op;
    if(photo)photos.put(photo,[owner,next.photoId]);
   }),
   ack:(owner,op,row)=>access(owner,state=>{
    if(row)storeRow(state,row);
    state.ops=state.ops.flatMap(current=>current.next.id!==op.next.id?[current]:[ackWine(current,op)].filter(Boolean));
   })
  };
 }
 const api={stageWine,overlayWines,mergeWine,ackWine,openOutbox};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;else Object.assign(globalThis,api);
})();
