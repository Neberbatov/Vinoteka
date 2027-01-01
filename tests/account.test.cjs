const {test}=require('node:test');const assert=require('node:assert/strict');const {runInNewContext}=require('node:vm');const {readFileSync}=require('node:fs');
const setup=(storage=new Map())=>{
 const elements={};const get=id=>elements[id]??={disabled:false,hidden:false,open:false,close(){this.open=false;},showModal(){this.open=true;},reset(){}};
 const email=get('emailForm'),code=get('codeForm');email.elements={email:{value:'a@example.test'}};code.elements={code:{value:'123456',focus(){}}};
 const buttons=['closeAccount','changeEmail','send','verify','syncJournal','signOut'].map(get);
 get('accountDialog').querySelectorAll=()=>buttons;
 let deliver,accept;const sends=new Promise(r=>deliver=r),verifies=new Promise(r=>accept=r);const calls=[];
 const callsForRead=[];
 const ctx={outbox:{read:async()=>null},cloudSession:null,vinotekaCloudConfig:{},localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},createVinotekaCloud:()=>({sendCode:a=>{calls.push(['send',a]);return sends;},verifyCode:(a,c)=>{calls.push(['verify',a,c]);return verifies;},readJournal:async()=>{callsForRead.push('read');throw Object.assign(Error('test'),{stage:'body',status:200,operation:'journal-read'});}}),$:get,text:(e,value)=>{e.textContent=value;}};
 runInNewContext(readFileSync(require.resolve('../account.js'),'utf8')+'\ninitAccount()',ctx);
 const submit=form=>form.onsubmit({preventDefault(){}});
 return {get,email,code,submit,deliver,accept,calls,callsForRead};
};
test('pending email delivery does not block entering a received code or closing and reopening the dialog',async()=>{
 const {get,email,code,submit,deliver,accept,calls}=setup();
 get('account').onclick();submit(email);
 assert.equal(code.hidden,false);assert.equal(email.hidden,true);
 assert.equal(get('closeAccount').disabled,false);get('closeAccount').onclick();assert.equal(get('accountDialog').open,false);
 get('account').onclick();assert.equal(code.hidden,false);submit(code);
 assert.deepEqual(calls,[['send','a@example.test'],['verify','a@example.test','123456']]);
 assert.equal(get('closeAccount').disabled,false);deliver();accept();await Promise.resolve();
});
test('opening the journal can be retried without consuming a second email code',async()=>{
 const {get,email,code,submit,deliver,accept,calls,callsForRead}=setup();
 submit(email);deliver();submit(code);accept({access_token:'test',user:{id:'u1'}});
 await new Promise(setImmediate);
 assert.match(get('accountStatus').textContent,/journal-read.*HTTP 200/);
 assert.equal(code.elements.code.required,false);
 submit(code);await new Promise(setImmediate);
 assert.deepEqual(calls.map(x=>x[0]),['send','verify']);assert.equal(callsForRead.length,2);
});
test('a reload remembers email and reuses an accepted session without another OTP',async()=>{
 const storage=new Map(), first=setup(storage);
 first.submit(first.email);first.deliver();first.submit(first.code);first.accept({access_token:'access',refresh_token:'refresh',expires_at:4102444800,user:{id:'u1'}});
 await new Promise(setImmediate);const next=setup(storage);await new Promise(setImmediate);
 assert.equal(next.email.elements.email.value,'a@example.test');assert.deepEqual(next.calls,[]);assert.equal(next.callsForRead.length,1);
 assert.ok(!JSON.stringify([...storage]).includes('123456'));
});
test('import keeps cloud entries and copies only new local wines, retaining wish status and photo',async()=>{
 const ctx={vinotekaCloudConfig:{},createVinotekaCloud:()=>({}),winePhotoRefs:(entry,owner)=>entry.photoIds??(owner?[entry.photoId]:[entry.id])};
 runInNewContext(readFileSync(require.resolve('../account.js'),'utf8'),ctx);
 const copied=[];const old={id:'cloud',name:'Alma',winery:'Valley',year:'2021',status:'tasted'};
 const gallery={id:'new',name:'Gallery',status:'tasted',photoIds:['three','one','two'],photoId:'three'};
 const result=await ctx.planLocalImport([old],[{...old,id:'duplicate',name:' ALMA '},{id:'local',name:'Other',status:'wish'},gallery],async id=>{copied.push(id);return id==='one'?'':`remote-${id}`;});
 assert.deepEqual(copied,['local','three','one','two']);assert.equal(result[0],old);assert.equal(result[1].status,'wish');assert.equal(result[1].photoId,'remote-local');
 assert.equal(result[2].photoId,'remote-three');assert.deepEqual(Array.from(result[2].photoIds),['remote-three','remote-two']);
 assert.deepEqual(gallery.photoIds,['three','one','two']);
});
