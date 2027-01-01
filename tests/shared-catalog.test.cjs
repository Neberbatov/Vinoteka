const {test}=require('node:test');const a=require('node:assert/strict');const {catalogSubmission,searchSharedWines}=require('../shared-catalog.js');
test('catalog publishes separate brand and manufacturer without including private fields',()=>{
 const name='Цвайгельт',brand='CHATEAU TAMAGNE',winery='ООО «Кубань-Вино»';
 const row=catalogSubmission({name,brand,winery,notes:'private',rating:'5',rating10:'10',price:'900',buyAt:'private',photoId:'secret',photoIds:['secret'],status:'tasted'});
 a.deepEqual(row,{publication_state:'pending',name,brand,winery,country:'',region:'',vintage:'',style:'',wine_type:'',grape:'',guide:'',guide_score:null,guide_source:''});
 a.equal(catalogSubmission({name,brand}).winery,'');
 a.deepEqual(searchSharedWines([row],{query:'chateau tamagne'}),[row]);
 a.deepEqual(searchSharedWines([row],{query:'кубань-вино'}),[row]);
});
test('publishing sends only explicitly shareable fields',()=>{const p=catalogSubmission({id:'local',name:'Alma',year:'2021',score:'91',notes:'private',rating10:'8',price:'900',photoId:'secret',photoIds:['secret','other-secret'],status:'wish',buyAt:'private'});a.equal(p.name,'Alma');a.equal(p.vintage,'2021');a.equal(p.guide_score,91);a.equal(p.publication_state,'pending');for(const k of ['id','notes','rating10','price','photoId','photoIds','status','buyAt'])a.ok(!Object.hasOwn(p,k));});
test('shared catalog can search and filter across countries, vintage, style and guide score',()=>{const wines=[{id:'a',name:'Alma',country:'Russia',vintage:'2021',style:'Красное',wine_type:'Сухое',guide_score:91},{id:'b',name:'Alma',country:'Chile',vintage:'2020',style:'Белое',guide_score:87}];a.deepEqual(searchSharedWines(wines,{query:'alma 2021',country:'Россия',style:'красное',type:'сухое',minScore:'90'}).map(w=>w.id),['a']);a.deepEqual(searchSharedWines(wines,{country:'Чили'}).map(w=>w.id),['b']);});
