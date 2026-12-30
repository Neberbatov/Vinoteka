const {test}=require('node:test');const assert=require('node:assert/strict');
const {cleanWinery,findWineries}=require('../wineries.js');
test('brief keeps its source and works without a link',()=>{const w=cleanWinery({id:'1',name:'  Альма ',region:'Крым',summary:'Справка',source:'Гид',sourceType:'guide'});assert.equal(w.name,'Альма');assert.equal(w.source,'Гид');assert.equal(w.url,'');});
test('invalid links and empty names cannot be saved',()=>{assert.throws(()=>cleanWinery({id:'1',name:'Альма',url:'javascript:alert(1)'}));assert.throws(()=>cleanWinery({id:'1',name:' '}));});
test('search matches names and regions, sorted by name',()=>{const a=cleanWinery({id:'a',name:'Янтарь',region:'Крым'}),b=cleanWinery({id:'b',name:'Альма',region:'Крым'}),c=cleanWinery({id:'c',name:'Дон'});assert.deepEqual(findWineries([a,c,b],' КРЫМ '),[b,a]);});
