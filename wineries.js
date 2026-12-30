'use strict';
(() => {
 const sourceTypes=['','guide','web','assistant','personal'];
 const norm=value=>String(value??'').trim().toLocaleLowerCase('ru').replaceAll('ё','е');
 const collator=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
 function cleanWinery(raw){
  if(!raw||typeof raw.id!=='string'||!raw.id.length||raw.id.length>120)throw Error('Некорректная запись о винодельне.');
  const item={id:raw.id};
  for(const [k,max] of Object.entries({name:160,country:80,region:160,summary:1500,sourceType:12,source:180,url:600})){const value=raw[k]??'';if(typeof value!=='string'||value.length>max)throw Error('Проверь поля винодельни.');item[k]=value.trim();}
  if(!item.name||!sourceTypes.includes(item.sourceType))throw Error('Проверь название и источник.');
  if(item.url&&!/^https?:\/\//i.test(item.url))throw Error('Ссылка должна начинаться с https:// или http://.');
  if(item.url)new URL(item.url);
  return item;
 }
 function findWineries(items,query){const q=norm(query);return items.filter(item=>['name','country','region','summary','source'].some(k=>norm(item[k]).includes(q))).sort((a,b)=>collator.compare(a.name,b.name));}
 const api={cleanWinery,findWineries};if(typeof module!=='undefined'&&module.exports)module.exports=api;else Object.assign(globalThis,api);
})();
