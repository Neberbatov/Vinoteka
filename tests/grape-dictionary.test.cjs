const {test}=require('node:test');
const assert=require('node:assert/strict');
const {grapeInputPart,mountGrapeSuggestions}=require('../grape-dictionary.js');

test('suggesting a grape replaces only the active blend part, only on selection',async()=>{
 const doc={createElement:()=>({addEventListener(_,fn){this.select=fn;}})};
 const input={value:'Шардоне, Mer; Саперави',selectionStart:12,ownerDocument:doc,
   addEventListener(name,fn){this[name]=fn;},focus(){},setSelectionRange(){}};
 const results={replaceChildren(...nodes){this.nodes=nodes;},append(node){this.nodes.push(node);}};
 assert.equal(grapeInputPart(input.value,input.selectionStart).prefix,'Mer');
 mountGrapeSuggestions(input,results,async(prefix)=>{
   assert.equal(prefix,'Mer');return ['Мерло'];
 },()=>true,0);
 await input.input();
 assert.equal(input.value,'Шардоне, Mer; Саперави');
 assert.equal(results.nodes[0].textContent,'Мерло');
 results.nodes[0].select();
 assert.equal(input.value,'Шардоне, Мерло; Саперави');
});

test('stale responses and unavailable lookup leave manual input usable',async()=>{
 const pending=[];
 const input={value:'Мер',selectionStart:3,ownerDocument:{createElement:()=>({addEventListener(){}})},addEventListener(name,fn){this[name]=fn;}};
 const results={replaceChildren(...nodes){this.nodes=nodes;},append(node){this.nodes.push(node);}};
 mountGrapeSuggestions(input,results,()=>new Promise((resolve,reject)=>pending.push({resolve,reject})),()=>true,0);
 const first=input.input(); await new Promise(resolve=>setTimeout(resolve,10));
 input.value='Незнакомый';input.selectionStart=input.value.length;
 const second=input.input();await new Promise(resolve=>setTimeout(resolve,10));
 pending[0].resolve(['Мерло']);pending[1].reject(new Error('offline'));
 await Promise.all([first,second]);
 assert.deepEqual(results.nodes,[]);assert.equal(input.value,'Незнакомый');
});

test('blend boundaries preserve decimal percentages and surrounding text',()=>{
 const value='45,5% Mer, Шардоне';
 const {start,end,prefix}=grapeInputPart(value,value.indexOf(', Шардоне'));
 assert.equal(prefix,'Mer');
 assert.equal(value.slice(start,end),'Mer');
});
