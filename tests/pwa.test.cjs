const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {runInNewContext}=require('node:vm');
const read=name=>readFileSync(resolve(__dirname,'..',name),'utf8');

test('updated HTML bypasses previous script and wine stylesheet URLs offline',async()=>{
 const html=read('index.html');
 const scripts=[...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
 const wineStyles=[...html.matchAll(/<link rel="stylesheet" href="([^"]*wine-(?:editor|guide)\.css[^"]*)"/g)].map(m=>m[1]);
 assert.equal(wineStyles.length,2);
 assert.ok(scripts.length);
 let install,finished,precached;
 const self={registration:{scope:'https://example.test/Vinoteka/'},addEventListener:(type,fn)=>{if(type==='install')install=fn;},skipWaiting:async()=>{}};
 runInNewContext(read('sw.js'),{self,URL,Request,caches:{open:async()=>({addAll:async paths=>{precached=Array.from(paths,p=>typeof p==='string'?p:p.url);}})}});
 install({waitUntil:p=>{finished=p;}});
 await finished;
 const sources=[...scripts,...wineStyles];
 for(const src of sources){
  assert.match(src,/\.(?:js|css)\?v=\d+$/,`${src} can reuse stale assets`);
  assert.ok(precached.includes(src)||precached.includes(new URL(src,self.registration.scope).href),`${src} not available offline`);
 }
 assert.equal(new Set(sources.map(src=>new URL(src,self.registration.scope).search)).size,1);
});

test('a complete update activates without waiting for old windows to close',async()=>{
 let install,finished,installed=false,activated=false;
 const self={registration:{scope:'https://example.test/Vinoteka/'},addEventListener:(type,fn)=>{if(type==='install')install=fn;},skipWaiting:async()=>{assert.equal(installed,true);activated=true;}};
 runInNewContext(read('sw.js'),{self,URL,Request,caches:{open:async()=>({addAll:async()=>{installed=true;}})}});
 install({waitUntil:p=>{finished=p;}});
 await finished;
 assert.equal(activated,true,'new offline shell is still waiting on an old window');
});
test('navigation prefers fresh HTML and falls back to the installed shell offline',async()=>{
 let handler,response,online=true;
 const base='https://example.test/Vinoteka/';
 const self={registration:{scope:base},addEventListener:(type,fn)=>{if(type==='fetch')handler=fn;}};
 const old=new Response('installed'),fresh=new Response('published');
 runInNewContext(read('sw.js'),{self,URL,Request,AbortController,setTimeout,clearTimeout,caches:{open:async()=>({match:async()=>old})},fetch:async()=>{if(!online)throw Error('offline');return fresh;}});
 const navigate=path=>{response=undefined;handler({request:{method:'GET',mode:'navigate',url:base+path},respondWith:p=>{response=p;}});return response;};
 assert.equal(await navigate(''),fresh);
 online=false;assert.equal(await navigate('?check=1'),old);
 assert.equal(navigate('connection-check.html'),undefined);
});
