const {test}=require('node:test');const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');const {readFileSync}=require('node:fs');
const {mergeWine,overlayWines,pendingPhotoIds}=require('../outbox.js');
const src=readFileSync(require.resolve('../journal-sync.js'),'utf8');
function setup(failing){
 const op={next:{id:'wine',photoIds:failing==='photo'?['photo']:[]},base:null,prior:[],uploads:failing==='photo'?['photo']:[]};
 const state={row:{revision:1,journal:{entries:[],wineries:[],countries:[]}},ops:[op]};
 const status={};let fail=true;
 const check=stage=>{if(fail&&stage===failing)throw Object.assign(Error('Bearer SECRET'),{status:403,stage:'http',code:'PRIVATE'});};
 const ctx={openOutbox:()=>({remember:async()=>state,read:async()=>state,photo:async()=>({}),ack:async()=>{state.ops=[];}}),cloudSession:{user:{id:'owner'}},saving:false,navigator:{},window:{addEventListener(){}},document:{addEventListener(){}},setTimeout(){},clearTimeout(){},mergeWine,overlayWines,pendingPhotoIds,$:()=>status,text:(el,s)=>el.value=s,render(){},say(){},revision:0,entries:[],wineries:[],countries:[],countryCatalog:()=>[],countryRecords:()=>[],decode:x=>x.entries,decodeWineries:x=>x.wineries,decodeCountries:x=>x.countries,activeSession:async()=>{check('session');return ctx.cloudSession;},cloud:{readJournal:async()=>{check('read');return state.row;},writeJournal:async()=>{check('write');return state.row;},writePhoto:async()=>check('photo')}};
 runInNewContext(src+'\npendingWines.push(...initialOps);',Object.assign(ctx,{indexedDB:{},initialOps:state.ops}));
 return {sync:()=>ctx.syncPending(),status,state,recover:()=>{fail=false;}};
}
for(const [stage,label] of Object.entries({session:'Обновление сессии',read:'Чтение дневника',write:'Запись дневника',photo:'Загрузка фото'}))test(`failed ${stage} shows its stage and safe status while retaining the queued wine`,async()=>{
 const t=setup(stage);assert.equal(await t.sync(),false);
 assert.match(t.status.value??'',new RegExp(`${label}.*HTTP 403`));assert.doesNotMatch(t.status.value,/SECRET|PRIVATE/);assert.equal(t.state.ops.length,1);
 assert.equal(await (t.recover(),t.sync()),true);assert.equal(t.status.value,'');assert.equal(t.state.ops.length,0);
});
