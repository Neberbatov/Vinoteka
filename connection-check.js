'use strict';
async function probeVinotekaConnection({url,key},fetcher=globalThis.fetch){
 const checks=[['GET /settings','/auth/v1/settings',{method:'GET',headers:{apikey:key}}],['POST /verify (без кода)','/auth/v1/verify',{method:'POST',headers:{apikey:key,'Content-Type':'application/json'},body:'{}'}]];
 return Promise.all(checks.map(async ([name,path,init])=>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
  try{const response=await fetcher(url+path,{...init,signal:controller.signal,cache:'no-store',credentials:'omit',redirect:'error'});return `${name}: HTTP ${response.status}${name.startsWith('POST')&&response.status===400?' — ожидаемо':''}`;}
  catch{return `${name}: ${controller.signal.aborted?'тайм-аут':'ошибка соединения'}`;}finally{clearTimeout(timer);}
 }));
}
if(typeof module!=='undefined'&&module.exports)module.exports={probeVinotekaConnection};
else document.addEventListener('DOMContentLoaded',()=>{
 const button=document.getElementById('runCheck'),result=document.getElementById('checkResult');
 button.onclick=async()=>{button.disabled=true;result.textContent='Проверяем…';try{result.textContent=(await probeVinotekaConnection(vinotekaCloudConfig)).join('\n');}finally{button.disabled=false;}};
});
