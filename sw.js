'use strict';
const version='24', prefix='vinoteka-2027:'+self.registration.scope+':', cache=prefix+version;
const shell=['./','./index.html','./style.css','./catalog.css','./wine-guide.css','./wine-interactions.css','./wine-editor.css','./outbox.js','./journal-sync.js','./app.js','./grape-dictionary.js','./catalog.js','./shared-catalog.js','./wineries.js','./wine-interactions.js','./cloud.js','./account.js','./app.webmanifest','./apple.png','./icon-192.png','./icon-512.png'].map(path=>/\.js$|\/wine-(?:editor|guide)\.css$/.test(path)?`${path}?v=${version}`:path);
const assets=new Set(shell.map(p=>new URL(p,self.registration.scope).href));
self.addEventListener('install',e=>e.waitUntil(caches.open(cache).then(c=>c.addAll(shell.map(path=>new Request(new URL(path,self.registration.scope),{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(prefix)&&k!==cache).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
const pages=new Set(['./','./index.html'].map(path=>new URL(path,self.registration.scope).pathname));
async function openPage(request){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),3000);
 try{const response=await fetch(request,{cache:'no-cache',signal:controller.signal});if(response.ok)return response;}
 catch{}finally{clearTimeout(timer);}
 const installed=await (await caches.open(cache)).match('./index.html');
 return installed??fetch(request);
}
self.addEventListener('fetch',e=>{
 const r=e.request;if(r.method!=='GET')return;
 if(r.mode==='navigate'){
  const url=new URL(r.url);if(url.origin===new URL(self.registration.scope).origin&&pages.has(url.pathname))e.respondWith(openPage(r));
  return;
 }
 if(assets.has(r.url))e.respondWith(caches.open(cache).then(async c=>(await c.match(r))||fetch(r)));
});
