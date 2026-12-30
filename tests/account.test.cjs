const {test}=require('node:test');const assert=require('node:assert/strict');const {runInNewContext}=require('node:vm');const {readFileSync}=require('node:fs');
const setup=()=>{
 const elements={};const get=id=>elements[id]??={disabled:false,hidden:false,open:false,close(){this.open=false;},showModal(){this.open=true;},reset(){}};
 const email=get('emailForm'),code=get('codeForm');email.elements={email:{value:'a@example.test'}};code.elements={code:{value:'123456',focus(){}}};
 const buttons=['closeAccount','changeEmail','send','verify','syncJournal','signOut'].map(get);
 get('accountDialog').querySelectorAll=()=>buttons;
 let deliver,accept;const sends=new Promise(r=>deliver=r),verifies=new Promise(r=>accept=r);const calls=[];
 const callsForRead=[];
 const ctx={cloudSession:null,vinotekaCloudConfig:{},createVinotekaCloud:()=>({sendCode:a=>{calls.push(['send',a]);return sends;},verifyCode:(a,c)=>{calls.push(['verify',a,c]);return verifies;},readJournal:async()=>{callsForRead.push('read');throw Object.assign(Error('test'),{stage:'body',status:200,operation:'journal-read'});}}),$:get,text:(e,value)=>{e.textContent=value;}};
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
