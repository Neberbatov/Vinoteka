'use strict';
const version='14', prefix='vinoteka-2027:'+self.registration.scope+':', cache=prefix+version;
const shell=['./','./index.html','./style.css','./catalog.css','./wine-guide.css','./wine-interactions.css','./wine-editor.css','./app.js','./catalog.js','./shared-catalog.js','./wineries.js','./wine-interactions.js','./cloud.js','./account.js','./app.webmanifest','./apple.png','./icon-192.png','./icon-512.png'].map(path=>path.endsWith('.js')?`${path}?v=${version}`:path);
const assets=new Set(shell.map(p=>new URL(p,self.registration.scope).href));
self.addEventListener('install',e=>e.waitUntil(caches.open(cache).then(c=>c.addAll(shell.map(path=>new Request(new URL(path,self.registration.scope),{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(prefix)&&k!==cache).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET'||(!assets.has(r.url)&&!(r.mode==='navigate'&&r.url.startsWith(self.registration.scope))))return;e.respondWith(caches.open(cache).then(async c=>{if(r.mode==='navigate')return (await c.match('./index.html'))||fetch(r);return (await c.match(r))||fetch(r);}));});
