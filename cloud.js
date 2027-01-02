'use strict';
(() => {
 const vinotekaCloudConfig=Object.freeze({url:'https://xbeszndkpwgsgjcgdtcj.supabase.co',key:'sb_publishable_qaOdg5EeftiTX2f-99IkVw_dFa2Dy3p'});
 function createVinotekaCloud({url,key},fetcher=globalThis.fetch){
  const origin=new URL(url);if(origin.protocol!=='https:'||origin.origin!==url||!origin.hostname.endsWith('.supabase.co')||!/^sb_publishable_[\w-]+$/.test(key))throw Error('Некорректная конфигурация облака.');
  async function request(path,{method='GET',token,body,prefer}={}){
   const headers={apikey:key,Accept:'application/json'};
   if(token)headers.Authorization=`Bearer ${token}`;if(body!==undefined)headers['Content-Type']='application/json';if(prefer)headers.Prefer=prefer;
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
   let response,data;
   const operation=path.startsWith('/auth/v1/verify')?'verify':path.startsWith('/auth/v1/otp')?'otp':path.includes('vinoteka_journals')?(method==='POST'?'journal-create':method==='GET'?'journal-read':'journal-write'):'api';
   const failure=(stage,status,code)=>Object.assign(Error('Supabase не выполнил запрос.'),{stage,status,code,operation});
   try{
    try{response=await fetcher(origin.origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal});}
    catch{throw failure(controller.signal.aborted?'timeout':'connection');}
    if(response.status!==204){try{data=await response.json();}catch{if(response.ok&&operation!=='otp'&&!(operation==='journal-create'&&response.status===201))throw failure(controller.signal.aborted?'body-timeout':'body',response.status);}}
   }finally{clearTimeout(timer);}
   if(!response.ok)throw failure('http',response.status,data?.code??data?.error_code);
   return data;
  }
  function auth(session){if(typeof session?.access_token!=='string'||!session.access_token||!session?.user?.id)throw Error('Сначала войди в аккаунт.');return session.access_token;}
  async function photo(session,id,blob,upsert=false){
   const token=auth(session),uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
   if(!uuid.test(session.user.id)||!uuid.test(id))throw Error('Недопустимый адрес фото.');
   const path=`/storage/v1/object/${blob?'':'authenticated/'}vinoteka-photos/${session.user.id}/${id}.jpg`;
   const headers={apikey:key,Authorization:`Bearer ${token}`};if(blob)headers['Content-Type']='image/jpeg';
   if(blob&&upsert)headers['x-upsert']='true';
   const body=blob?await blob.arrayBuffer():undefined;
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
   try{
    const response=await fetcher(origin.origin+path,{method:blob?'POST':'GET',headers,body,cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal});
    if(!response.ok){const error=Error(blob?`Сервер отклонил загрузку фото (HTTP ${response.status}).`:'Не удалось получить фото.');error.status=response.status;throw error;}
    return blob?undefined:await response.blob();
   }catch(e){if(blob&&!e.status)throw Error('Не удалось загрузить фото. Проверь интернет и повтори сохранение.');throw e;}finally{clearTimeout(timer);}
  }
  const journalPath=(session,extra={})=>`/rest/v1/vinoteka_journals?${new URLSearchParams({select:'revision,journal',owner_id:`eq.${session.user.id}`,...extra})}`;
  function verifyCode(email,token){return request('/auth/v1/verify',{method:'POST',body:{email,token,type:'email'}});}
  return Object.freeze({
   async grapeSuggestions(prefix){
    const rows=await request('/rest/v1/rpc/vinoteka_grape_prefix',{method:'POST',body:{prefix}});
    return Array.isArray(rows)?rows.map(row=>row?.name):[];
   },
   readPhoto:(session,id)=>photo(session,id),writePhoto:(session,id,blob,upsert)=>photo(session,id,blob,upsert),
   sendCode:email=>request('/auth/v1/otp',{method:'POST',body:{email,create_user:false}}),verifyCode,
   refresh:refresh_token=>request('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token}}),
   signOut:session=>request('/auth/v1/logout?scope=local',{method:'POST',token:auth(session)}),
   telegramStatus:session=>request('/rest/v1/rpc/vinoteka_telegram_status',{method:'POST',token:auth(session),body:{}}),
   telegramStart:session=>request('/rest/v1/rpc/vinoteka_telegram_start',{method:'POST',token:auth(session),body:{}}),
   telegramConfirm:(session,code)=>request('/rest/v1/rpc/vinoteka_telegram_confirm',{method:'POST',token:auth(session),body:{p_confirmation:code}}),
   telegramUnlink:session=>request('/rest/v1/rpc/vinoteka_telegram_unlink',{method:'POST',token:auth(session),body:{}}),
   async readJournal(session){const token=auth(session),rows=await request(journalPath(session),{token});return rows[0]??null;},
   async createJournal(session){const token=auth(session);await request('/rest/v1/vinoteka_journals?on_conflict=owner_id',{method:'POST',token,body:{owner_id:session.user.id},prefer:'resolution=ignore-duplicates'});return this.readJournal(session);},
   async writeJournal(session,revision,journal){const token=auth(session);if(!Number.isSafeInteger(revision)||revision<0||revision>=Number.MAX_SAFE_INTEGER)throw Error('Некорректная версия дневника.');const rows=await request(journalPath(session,{revision:`eq.${revision}`}),{method:'PATCH',token,body:{revision:revision+1,journal},prefer:'return=representation'});if(rows.length!==1){const err=Error('Дневник уже изменился на другом устройстве.');err.name='VinotekaConflict';throw err;}return rows[0];},
   listCatalog:(session,limit=100,offset=0)=>request(`/rest/v1/vinoteka_catalog_wines?${new URLSearchParams({select:'id,name,brand,winery,country,region,vintage,style,wine_type,grape,guide,guide_score,guide_source',publication_state:'eq.published',order:'name.asc,id.asc',limit,offset})}`,{token:auth(session)}),
   submitCatalog:(session,body)=>request('/rest/v1/vinoteka_catalog_wines?select=id',{method:'POST',token:auth(session),body,prefer:'return=representation'}),
   recommend:(session,wine_id)=>request('/rest/v1/rpc/vinoteka_recommend_catalog_wine',{method:'POST',token:auth(session),body:{wine_id}}),
  });
 }
 const api={createVinotekaCloud,vinotekaCloudConfig};if(typeof module!=='undefined'&&module.exports)module.exports=api;else Object.assign(globalThis,api);
})();
