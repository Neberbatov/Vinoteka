const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {runInNewContext}=require('node:vm');
const read=name=>readFileSync(resolve(__dirname,'..',name),'utf8');

test('updated HTML bypasses previous script URLs and remains usable offline',async()=>{
 const html=read('index.html');
 const scripts=[...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
 assert.ok(scripts.length);
 let install,finished,precached;
 const self={registration:{scope:'https://example.test/Vinoteka/'},addEventListener:(type,fn)=>{if(type==='install')install=fn;},skipWaiting:async()=>{}};
 runInNewContext(read('sw.js'),{self,URL,Request,caches:{open:async()=>({addAll:async paths=>{precached=Array.from(paths,p=>typeof p==='string'?p:p.url);}})}});
 install({waitUntil:p=>{finished=p;}});
 await finished;
 for(const src of scripts){
  assert.match(src,/\.js\?v=\d+$/,`${src} can reuse stale JavaScript`);
  assert.ok(precached.includes(src)||precached.includes(new URL(src,self.registration.scope).href),`${src} not available offline`);
 }
 assert.equal(new Set(scripts.map(src=>new URL(src,self.registration.scope).search)).size,1);
});

test('a complete update activates without waiting for old windows to close',async()=>{
 let install,finished,installed=false,activated=false;
 const self={registration:{scope:'https://example.test/Vinoteka/'},addEventListener:(type,fn)=>{if(type==='install')install=fn;},skipWaiting:async()=>{assert.equal(installed,true);activated=true;}};
 runInNewContext(read('sw.js'),{self,URL,Request,caches:{open:async()=>({addAll:async()=>{installed=true;}})}});
 install({waitUntil:p=>{finished=p;}});
 await finished;
 assert.equal(activated,true,'new offline shell is still waiting on an old window');
});
