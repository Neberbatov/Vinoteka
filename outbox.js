'use strict';
(() => {
 const sameValue=(a,b)=>a===b||(Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((id,i)=>id===b[i]));
 const same=(a,b)=>a===b||!!(a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>sameValue(a[k],b[k])));
 const photoRefs=entry=>entry.photoIds??(entry.photoId?[entry.photoId]:[]);
 const pendingPhotoIds=op=>op?.uploads??(op?.photo?photoRefs(op.next):[]); // Existing v17 queues use a boolean.
 function stageWine(previous,token,base,next,newPhotoIds=[]){
  if(previous&&!same(previous.next,base))throw Object.assign(Error('Карточка уже изменена в другой вкладке. Скопируй свои правки перед закрытием формы.'),{name:'VinotekaLocalConflict'});
  const pending=new Set([...pendingPhotoIds(previous),...newPhotoIds]);
  return {token,base:previous?previous.base:(base??null),next,uploads:photoRefs(next).filter(id=>pending.has(id)),prior:previous?[...previous.prior,previous.next].slice(-8):[]};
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
   stage:(owner,base,next,newPhotos,token,resolveConflict=false)=>access(owner,(state,photos)=>{
    if(!state.row)throw Error('Локальная копия дневника недоступна.');
    const at=state.ops.findIndex(op=>op.next.id===next.id),previous=state.ops[at];
    const op=stageWine(previous,token,base,next,newPhotos?.keys());
    if(resolveConflict){op.base=state.row?.journal.entries.find(entry=>entry.id===next.id)??null;op.prior=[];}
    if(at<0)state.ops.push(op);else state.ops[at]=op;
    if(newPhotos)for(const [id,blob] of newPhotos)photos.put(blob,[owner,id]);
   }),
   ack:(owner,op,row)=>access(owner,state=>{
    if(row)storeRow(state,row);
    state.ops=state.ops.flatMap(current=>current.next.id!==op.next.id?[current]:[ackWine(current,op)].filter(Boolean));
   })
  };
 }
 const api={stageWine,pendingPhotoIds,overlayWines,mergeWine,ackWine,openOutbox};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;else Object.assign(globalThis,api);
})();
