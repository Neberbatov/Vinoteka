'use strict';
const $=id=>document.getElementById(id), key='vinoteka-2027-v1', form=$('wineForm'), editor=$('editor'), backup=$('backupDialog');
const fields={name:160,year:4,region:120,grape:120,style:16,rating:3,date:10,notes:2000,guide:120,score:3,source:600,guideNotes:2000};
let entries=[], tab='tasted', editing=null, storageOk=true;
const text=(el,value)=>{el.textContent=value;return el;};
const say=value=>text($('feedback'),value);
function clean(raw){
 if(!raw||typeof raw!=='object'||typeof raw.id!=='string'||!raw.id.length||raw.id.length>120||!['tasted','wish'].includes(raw.status)) throw Error('Некорректная запись');
 const entry={id:raw.id,status:raw.status};
 for(const [k,max] of Object.entries(fields)){const v=raw[k]??'';if(typeof v!=='string'||v.length>max)throw Error('Некорректное поле');entry[k]=v.trim();}
 if(!entry.name || (entry.year&&!/^\d{4}$/.test(entry.year)) || (entry.date&&!/^\d{4}-\d{2}-\d{2}$/.test(entry.date))) throw Error('Проверь название и даты');
 if(entry.rating&&!['1','1.5','2','2.5','3','3.5','4','4.5','5','1.0','2.0','3.0','4.0','5.0'].includes(entry.rating))throw Error('Оценка должна быть от 1 до 5 с шагом 0,5');
 if(entry.score&&(!/^\d{1,3}$/.test(entry.score)||Number(entry.score)>100))throw Error('Оценка гида должна быть от 0 до 100');
 if(entry.source&&!['https:','http:'].includes(new URL(entry.source).protocol))throw Error('Используй ссылку HTTP или HTTPS');
 return entry;
}
function decode(raw){if(raw?.version!==1||!Array.isArray(raw.entries)||raw.entries.length>10000)throw Error('Неизвестный формат копии');return raw.entries.map(clean);}
try{const raw=localStorage.getItem(key);if(raw)entries=decode(JSON.parse(raw));}catch{storageOk=false;say('Не удалось открыть журнал. Существующие данные не перезаписываются.');}
function save(next){if(!storageOk)throw Error('Хранилище недоступно');localStorage.setItem(key,JSON.stringify({version:1,entries:next}));entries=next;}
function node(tag,value,cls){const n=text(document.createElement(tag),value);if(cls)n.className=cls;return n;}
function render(){
 for(const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed',String(b.dataset.tab===tab));
 const query=$('search').value.trim().toLocaleLowerCase('ru');const list=$('list');list.replaceChildren();
 const visible=entries.filter(e=>e.status===tab&&Object.keys(fields).some(k=>e[k].toLocaleLowerCase('ru').includes(query)));
 if(!visible.length){const empty=node('div','','empty');empty.append(node('h2',query?'Ничего не найдено':tab==='tasted'?'Пока нет дегустаций':'Пока нет рекомендаций'),node('p',query?'Попробуй другое название, сорт или регион.':tab==='tasted'?'Добавь первое вино и запиши, чем оно запомнилось.':'Сохрани вино из гида, чтобы не забыть попробовать.'));list.append(empty);return;}
 for(const e of visible){const card=node('article','','entry');const content=node('div','','details');const meta=[e.style,e.region,e.grape,e.year].filter(Boolean).join(' · ');if(meta)content.append(node('p',meta,'meta'));content.append(node('h2',e.name));if(e.date)content.append(node('p',e.date.split('-').reverse().join('.'),'meta'));const scores=node('div','','scores');if(e.rating)scores.append(node('span',`Моя ${e.rating.replace('.',',')}/5`));if(e.score)scores.append(node('span',`Гид ${e.score}/100`));if(scores.childElementCount)content.append(scores);if(e.notes)content.append(node('p',e.notes,'notes'));if(e.guide||e.guideNotes)content.append(node('p',[e.guide,e.guideNotes].filter(Boolean).join(' — '),'guide'));if(e.source){const a=node('a','Источник оценки');a.href=e.source;a.target='_blank';a.rel='noopener noreferrer';content.append(a);}const edit=node('button','Редактировать','quiet edit');edit.onclick=()=>openEditor(e);card.append(content,edit);list.append(card);}
}
function openEditor(entry){editing=entry?.id??null;form.reset();for(const k of Object.keys(fields))form.elements.namedItem(k).value=entry?.[k]??'';form.elements.status.value=entry?.status??tab;text($('formTitle'),entry?'Редактировать запись':'Добавить вино');$('remove').hidden=!entry;text($('formError'),'');editor.showModal();}
form.onsubmit=event=>{event.preventDefault();try{const entry=clean({...Object.fromEntries(new FormData(form)),id:editing??(globalThis.crypto?.randomUUID?.()??`${Date.now()}-${Math.random().toString(36).slice(2)}`)});save(editing?entries.map(e=>e.id===editing?entry:e):[entry,...entries]);tab=entry.status;$('search').value='';editor.close();say('Запись сохранена.');render();}catch(e){text($('formError'),e.message||'Не удалось сохранить запись.');}};
$('remove').onclick=()=>{if(!editing||!confirm('Удалить эту запись из журнала?'))return;try{save(entries.filter(e=>e.id!==editing));editor.close();say('Запись удалена.');render();}catch(e){text($('formError'),e.message);}};
$('search').oninput=render;for(const b of document.querySelectorAll('[data-tab]'))b.onclick=()=>{tab=b.dataset.tab;say('');render();};$('add').onclick=()=>openEditor();$('closeEditor').onclick=()=>editor.close();$('backup').onclick=()=>{text($('backupStatus'),'');backup.showModal();};$('closeBackup').onclick=()=>backup.close();
$('export').onclick=()=>{const link=node('a','');const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,entries},null,2)],{type:'application/json'}));link.href=url;link.download='vinoteka-backup.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('importFile').onchange=async event=>{const file=event.target.files[0];if(!file)return;try{if(file.size>8_000_000)throw Error('Файл больше 8 МБ');const incoming=decode(JSON.parse(await file.text()));const ids=new Set(entries.map(e=>e.id));const fresh=incoming.filter(e=>!ids.has(e.id)&&ids.add(e.id));if(fresh.length)save([...fresh,...entries]);render();text($('backupStatus'),`Добавлено записей: ${fresh.length}.`);}catch(e){text($('backupStatus'),`Не удалось импортировать файл. ${e.message}`);}finally{event.target.value='';}};
render();if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('./sw.js').catch(()=>say('Офлайн-режим недоступен.'));
