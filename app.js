'use strict';
const $=id=>document.getElementById(id), key='vinoteka-2027-v1', form=$('wineForm'), editor=$('editor'), backup=$('backupDialog');
const fields={name:160,year:4,region:120,grape:120,style:16,rating:3,rating10:2,date:10,notes:2000,guide:120,score:3,source:600,guideNotes:2000,brand:120,winery:120,wineType:80,price:11,buyAt:600,alcohol:20,bottles:40,valueScore:40,award:80,vineyard:2000,production:2000,guideTasting:2000,guideSummary:2000};
Object.assign(fields,{country:80,tastedAt:35,catalogId:36,photoId:36});
const tastingProfileLabel='Дегустационный профиль';
const maxWinePhotos=3, winePhotoUuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let cloudSession=null,revision=0,saving=false;
let entries=[], wineries=[], countries=[], tab='tasted', editing=null, editingWinery=null, storageOk=true;
const text=(el,value)=>{el.textContent=value;return el;};
const say=value=>text($('feedback'),value);
function cleanTastingTags(raw){
 if(!Array.isArray(raw)||raw.some(tag=>typeof tag!=='string'||/[,\r\n]/.test(tag)))throw Error(`${tastingProfileLabel}: некорректный список тегов.`);
 const tags=new Map();
 for(const item of raw){
  const tag=item.trim().replace(/\s+/g,' '),key=tag.normalize('NFC').toLocaleLowerCase('ru');
  if(tag.length>40)throw Error(`${tastingProfileLabel}: не больше 40 знаков в теге.`);
  if(tag&&!tags.has(key))tags.set(key,tag);
 }
 if(tags.size&&(tags.size<3||tags.size>5))throw Error(`${tastingProfileLabel}: введи от 3 до 5 разных тегов или оставь поле пустым.`);
 return [...tags.values()];
}
function clean(raw){
 if(!raw||typeof raw!=='object'||typeof raw.id!=='string'||!raw.id.length||raw.id.length>120||!['tasted','wish'].includes(raw.status)) throw Error('Некорректная запись');
 const entry={id:raw.id,status:raw.status};
 for(const [k,max] of Object.entries(fields)){const v=raw[k]??'';if(typeof v!=='string'||v.length>max)throw Error('Некорректное поле');entry[k]=v.trim();}
 // Keep blank brands absent so pending edits serialized before #16 still match their server base.
 if(!entry.brand)delete entry.brand;
 // Missing and empty tag fields share the legacy representation in the outbox.
 const tags=cleanTastingTags(raw.tastingTags??[]);if(tags.length)entry.tastingTags=tags;
 if(Object.hasOwn(raw,'photoIds')){
  const ids=raw.photoIds;
  if(!Array.isArray(ids)||ids.length>maxWinePhotos||ids.some(id=>typeof id!=='string'||!winePhotoUuid.test(id))||new Set(ids).size!==ids.length)throw Error('Некорректный список фото.');
  entry.photoIds=ids.slice();entry.photoId=ids[0]??'';
 }
 if(!entry.name || (entry.year&&!/^\d{4}$/.test(entry.year)) || (entry.date&&!/^\d{4}-\d{2}-\d{2}$/.test(entry.date))) throw Error('Проверь название и даты');
 if(entry.rating&&!['1','1.5','2','2.5','3','3.5','4','4.5','5','1.0','2.0','3.0','4.0','5.0'].includes(entry.rating))throw Error('Оценка должна быть от 1 до 5 с шагом 0,5');
 if(!Object.hasOwn(raw,'rating10')&&entry.rating)entry.rating10=String(Number(entry.rating)*2);
 if(entry.rating10&&!/^(?:[1-9]|10)$/.test(entry.rating10))throw Error('Оценка должна быть целым числом от 1 до 10');
 // The previous Telegram import wrote UTC timestamps without milliseconds.
 if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(entry.tastedAt))entry.tastedAt=entry.tastedAt.replace(/Z$/,'.000Z');
 if(entry.tastedAt&&!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.tastedAt))throw Error('Проверь дату отметки.');
 if(entry.price&&(!/^\d{1,8}(?:\.\d{1,2})?$/.test(entry.price)||Number(entry.price)>99999999))throw Error('Проверь цену');
 if(entry.score&&(!/^\d{1,3}$/.test(entry.score)||Number(entry.score)>100))throw Error('Оценка гида должна быть от 0 до 100');
 if(entry.source&&!['https:','http:'].includes(new URL(entry.source).protocol))throw Error('Используй ссылку HTTP или HTTPS');
 return entry;
}
function decode(raw,withoutPhotos=false){if(raw?.version!==1||!Array.isArray(raw.entries)||raw.entries.length>10000)throw Error('Неизвестный формат копии');return raw.entries.map(e=>clean(withoutPhotos?{...e,photoIds:[],photoId:''}:e));}
function decodeWineries(raw){const list=raw.wineries===undefined?[]:raw.wineries;if(!Array.isArray(list)||list.length>10000)throw Error('Некорректный список виноделен.');return list.map(globalThis.cleanWinery);}
function decodeCountries(raw){const c=raw.countries??[];if(!Array.isArray(c)||c.length>10000||c.some(x=>typeof x!=='string'||x.length>80))throw Error('Проверь список стран.');return c;}
const countryRecords=(wines,makers)=>[...wines,...makers.map(w=>({...w,id:`winery:${w.id}`}))];
function load(){try{const text=localStorage.getItem(key);if(text){const raw=JSON.parse(text), wines=decode(raw), makers=decodeWineries(raw);countries=countryCatalog(countryRecords(wines,makers),decodeCountries(raw));entries=wines;wineries=makers;}}catch{storageOk=false;say('Не удалось открыть журнал. Существующие данные не перезаписываются.');}}
function saveLocal(next,nextWineries=wineries,knownCountries=countries){
 if(cloudSession)throw Error('Аккаунт изменился. Локальная карточка не отправлена в облако.');
 if(!storageOk)throw Error('Хранилище недоступно');
 const nextCountries=countryCatalog(countryRecords(next,nextWineries),knownCountries);
 localStorage.setItem(key,JSON.stringify({version:1,entries:next,wineries:nextWineries,countries:nextCountries}));
 entries=next;wineries=nextWineries;countries=nextCountries;
}
async function save(next,nextWineries=wineries,knownCountries=countries){
 if(saving)throw Error('Дождись завершения сохранения.');
 const nextCountries=countryCatalog(countryRecords(next,nextWineries),knownCountries),journal={version:1,entries:next,wineries:nextWineries,countries:nextCountries};
 if(cloudSession){if(pendingWines.length)throw Error('Сначала дождись синхронизации карточек.');const baseRevision=revision;saving=true;try{const session=await activeSession();await showCloudJournal(await cloud.writeJournal(session,baseRevision,journal),session.user.id);return;}finally{saving=false;}}
 saveLocal(next,nextWineries,knownCountries);
}
async function saveLocalCard(entry,id,photos){
 if(saving||cloudSession)throw Error('Дождись завершения сохранения.');
 saving=true;
 try{if(photos.size)await photoOp('readwrite',store=>{for(const [key,blob] of photos)store.put(blob,key);});saveLocal(id?entries.map(e=>e.id===id?entry:e):[entry,...entries]);}
 finally{saving=false;}
}
const localPhoto=id=>photoOp('readonly',store=>store.get(id));
const winePhotoRefs=(e,owner)=>e.photoIds??(owner?(e.photoId?[e.photoId]:[]):[e.id]);
async function readWinePhoto(id,owner){
 if(cloudSession?.user.id!==owner)return null;
 if(!owner)return localPhoto(id);
 const cached=await outbox.photo(owner,id).catch(()=>null);if(cloudSession?.user.id!==owner)return null;if(cached)return cached;
 const session=await activeSession();if(session.user.id!==owner)return null;
 const blob=await cloud.readPhoto(session,id);if(cloudSession?.user.id!==owner)return null;
 void outbox.cachePhoto(owner,id,blob).catch(()=>{});return blob;
}
function winePhoto(e){const owner=cloudSession?.user.id,id=winePhotoRefs(e,owner)[0];return id?readWinePhoto(id,owner):Promise.resolve(null);}
function loadPhotoImage(img,blob){const url=URL.createObjectURL(blob);img.onload=img.onerror=()=>URL.revokeObjectURL(url);img.src=url;}
function node(tag,value,cls){const n=text(document.createElement(tag),value);if(cls)n.className=cls;return n;}
function appendTastingProfile(parent,tags){
 if(!tags?.length)return;
 const section=node('section','','wine-detail-section'),list=node('ul','','wine-detail-tags');list.setAttribute('role','list');
 for(const tag of tags)list.append(node('li',tag));
 section.append(node('h3',tastingProfileLabel),list);parent.append(section);
}
let size='m',db;
try{if(localStorage.getItem('vinoteka-density')==='s')size='s';}catch{}
function photoOp(mode,action){
 db??=new Promise((resolve,reject)=>{const r=indexedDB.open('vinoteka-photos',1);r.onupgradeneeded=()=>r.result.createObjectStore('photos');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 return db.then(database=>new Promise((resolve,reject)=>{const t=database.transaction('photos',mode);t.onabort=()=>reject(t.error);try{const r=action(t.objectStore('photos'));t.oncomplete=()=>resolve(r?.result);}catch(e){t.abort();reject(e);}}));
}
async function preparePhoto(file){
 if(!file.type.startsWith('image/')||file.size>25_000_000)throw Error('Выбери изображение до 25 МБ.');
 let image,objectUrl;
 try{
  try{image=await createImageBitmap(file);}catch{
   objectUrl=URL.createObjectURL(file);image=new Image();
   await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(Error('Не удалось открыть фото. Попробуй выбрать JPEG или PNG.'));image.src=objectUrl;});
  }
  const w=image.naturalWidth??image.width,h=image.naturalHeight??image.height,k=Math.min(1,1200/Math.max(w,h));
  const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(w*k));canvas.height=Math.max(1,Math.round(h*k));
  const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
  return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Не удалось подготовить фото.')),'image/jpeg',.84));
 }finally{image?.close?.();if(objectUrl)URL.revokeObjectURL(objectUrl);}
}
function options(id,values){const el=$(id),current=el.value;el.length=1;for(const value of [...new Set(values.filter(Boolean))])el.add(new Option(value,value));el.value=values.includes(current)?current:'';}
function fillCountries(el,values,first,other=false){el.replaceChildren(new Option(first,''));for(const c of values)el.add(new Option(`${countryFlag(c)} ${c}`,c));if(other)el.add(new Option('Другое','__other'));}
function refreshCountryFilter(id){const el=$(id),preferred=el.value;fillCountries(el,countryCatalog(countryRecords(entries,wineries),countries,1),'Любая');el.value=[...el.options].some(o=>o.value===preferred)?preferred:'';}
function openCountryPicker(id,country=''){const el=$(id),custom=$(id+'Other'),items=countryCatalog([],countries),value=countryName(country);fillCountries(el,items,'Не указана',true);el.value=value&&!items.includes(value)?'__other':value;custom.value=el.value==='__other'?value:'';el.onchange=()=>{custom.parentElement.hidden=el.value!=='__other';custom.required=el.value==='__other';};el.onchange();}
function readCountry(id){return countryName($(id).value==='__other'?$(id+'Other').value:$(id).value);}
const priceText=e=>e.price&&`${Number(e.price).toLocaleString('ru-RU')} ₽`;
const ratingText=e=>e.rating10&&`${e.rating10}/10`;
function appendWineCardSummary(content,region,year,grape){
 const summary=[region,year,grape].map(value=>String(value??'').trim()).filter(Boolean).join(' · ');
 if(summary)content.append(node('p',summary,'meta wine-card-summary'));
}
function parameters(e){return [['Производитель',e.winery],['Вид',e.style],['Тип',e.wineType],['Оценка',ratingText(e)],['Цена',priceText(e)]];}
function specs(e){const table=node('dl','','specs');for(const [k,v] of parameters(e)){const row=node('div','','spec');row.append(node('dt',k),node('dd',v||'—'));table.append(row);}return table;}
const detailTitle=$('detailTitle');
let detailOrigin='tasted';
function closeWineDetail(){ $('wineDetail').close();tab=detailOrigin;render(); }
async function updateTaste(e){try{const next=changeTasted(e,new Date().toISOString());if(cloudSession){if(!await saveAccountWine(e,next,null))return;}else await save(entries.map(row=>row.id===e.id?next:row));say(next.status==='tasted'?'Вино добавлено в «Мои вина».':'Вино возвращено в «Рекомендации».');render();openDetail(next,true);}catch(err){text($('tasteStatus'),err.message);}}
function openDetail(e,keepOrigin=false){
 if(!keepOrigin)detailOrigin=tab;
 const dlg=$('wineDetail'),tasted=e.status==='tasted';dlg.querySelector('.taste-controls')?.remove();const controls=node('div','','taste-controls'),hint=node('p',tasted?'Пробовал':'Пробовал · удерживай 3 с','taste-hint');hint.id='tasteStatus';hint.setAttribute('role','status');
 controls.append(tastingButton(tasted,()=>{const stamp=e.tastedAt?new Date(e.tastedAt):null;const date=stamp&&!Number.isNaN(stamp.valueOf())?stamp.toLocaleDateString('ru-RU'):e.date?e.date.split('-').reverse().join('.'):'Дата не указана';text(hint,tasted?date:'Удерживай 3 секунды');},()=>updateTaste(e)),hint);dlg.querySelector('header').prepend(controls);
 text(detailTitle,e.name);const body=$('detailBody');body.replaceChildren();
 const section=(parent,label,value)=>{const block=node('section','','wine-detail-section');block.append(node('h3',label));if(label==='Где купить'&&/^https?:\/\//i.test(value)){try{const url=new URL(value);const a=node('a',value);a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';block.append(a);}catch{}}if(block.childElementCount===1)block.append(node('p',value||'Не указано','notes'));parent.append(block);};
 const spread=node('div','','guide-spread'),visual=node('div','','guide-visual'),copy=node('div','','guide-copy');spread.append(visual,copy);body.append(spread);
 const badge=node('div','','guide-badge');badge.append(node('strong',e.score||'—'),node('small','балл гида'));visual.append(badge);if(e.award)visual.append(node('p',e.award,'guide-award'));
 const placeholder=node('p','Нет фото','guide-no-photo'),gallery=node('div','','guide-gallery'),owner=cloudSession?.user.id;visual.append(placeholder,gallery);
 winePhotoRefs(e,owner).forEach((id,index)=>{
  const img=node('img','','guide-bottle');img.alt=`Фото ${index+1}: ${e.name}`;img.hidden=true;gallery.append(img);
  readWinePhoto(id,owner).then(blob=>{if(!blob||!img.isConnected||cloudSession?.user.id!==owner)return;loadPhotoImage(img,blob);img.hidden=false;placeholder.hidden=true;}).catch(()=>{});
 });
 copy.append(detailTitle);if(e.brand)copy.append(node('p',e.brand,'wine-brand'));copy.append(countryFlagButton(e.country));const type=[e.style,e.wineType].filter(Boolean).join(' · ');if(type)copy.append(node('p',type,'guide-type'));
 appendTastingProfile(copy,e.tastingTags);
 const facts=node('dl','','guide-facts');for(const [label,value] of [['Регион',e.region],['Производитель',e.winery],['Год урожая',e.year],['Алкоголь',e.alcohol],['Тираж',e.bottles],['Цена / качество',e.valueScore],['Сорт винограда',e.grape]]){const row=node('div','','');row.append(node('dt',label),node('dd',value||'—'));facts.append(row);}copy.append(facts);
 if(e.guideTasting)section(copy,'Дегустация',e.guideTasting);
 for(const [label,value] of [['Виноградник',e.vineyard],['Производство',e.production],['Рекомендации',e.guideNotes],['Резюме',e.guideSummary]])section(copy,label,value);
 if(e.guide)copy.append(node('p',e.guide,'guide-type'));if(e.source){const a=node('a','Источник оценки');a.href=e.source;a.target='_blank';a.rel='noopener noreferrer';copy.append(a);}
 const personal=node('div','','guide-personal');personal.append(node('h3',tasted?'Личный дневник':'Покупка'));body.append(personal);
 const extra=tasted?[['Моё мнение',e.notes],['Моя оценка',ratingText(e)]]:[];for(const [label,value] of [...extra,['Где купить',e.buyAt],['Цена',priceText(e)]])section(personal,label,value);
 $('editDetail').onclick=()=>{dlg.close();openEditor(e);};if(!dlg.open)dlg.showModal();else controls.querySelector('button').focus({preventScroll:true});
}
function render(){
 for(const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed',String(b.dataset.tab===tab));
 const shared=tab==='catalog';$('sharedPanel').hidden=!shared;$('add').setAttribute('aria-label',tab==='wineries'?'Добавить винодельню':shared?'Предложить вино в каталог':'Добавить вино');
 const wineryMode=tab==='wineries';$('wineryPanel').hidden=!wineryMode;$('wineTools').hidden=wineryMode||shared;$('list').hidden=wineryMode||shared;
 for(const b of document.querySelectorAll('[data-size]')) b.setAttribute('aria-pressed',String(b.dataset.size===size));
 $('filters').hidden=wineryMode||shared;
 if(shared){renderSharedCatalog();return;}
 if(wineryMode){renderWineries();return;}
 options('styleFilter',[...form.elements.style.options].map(o=>o.value));options('typeFilter',entries.map(e=>e.wineType).sort());options('ratingFilter',Array.from({length:10},(_,i)=>String(i+1)));refreshCountryFilter('wineCountryFilter');
 const filters=Object.fromEntries(new FormData($('filterForm')));
 const list=$('list');list.className=`size-${size}`;list.replaceChildren();const visible=globalThis.selectWines(entries,tab,filters);
 if(!visible.length){const empty=node('div','','empty');empty.append(node('h2',Object.values(filters).some(Boolean)?'Ничего не найдено':tab==='wish'?'Пока нет рекомендаций':'Пока нет вин'));list.append(empty);return;}
 for(const e of visible){const card=node('article','','entry');const content=node('div','','details');const title=node('button',e.name,'wine-title');title.onclick=()=>openDetail(e);const h=node('h2','','entry-title');h.append(title);if(e.country)h.append(countryFlagButton(e.country));content.append(h);if(e.brand)content.append(node('p',e.brand,'wine-brand'));appendWineCardSummary(content,e.region,e.year,e.grape);content.append(specs(e));const placeholder=node('span','Нет фото','bottle');card.append(placeholder,content);list.append(card);
  winePhoto(e).then(blob=>{if(!blob||!placeholder.isConnected)return;const button=node('button','','bottle');button.setAttribute('aria-label',`Увеличить фото: ${e.name}`);const img=document.createElement('img');img.alt='';const url=URL.createObjectURL(blob);img.onload=img.onerror=()=>URL.revokeObjectURL(url);img.src=url;button.append(img);button.onclick=()=>{const large=$('largePhoto');if(large.dataset.url)URL.revokeObjectURL(large.dataset.url);large.dataset.url=URL.createObjectURL(blob);large.src=large.dataset.url;$('photoDialog').showModal();};placeholder.replaceWith(button);}).catch(()=>{});
 }
}
const wineryEditor=$('wineryEditor'),wineryForm=$('wineryForm');
function renderWineries(){
 refreshCountryFilter('wineryCountryFilter');const list=$('wineryList'),q=$('winerySearch').value,country=$('wineryCountryFilter').value;list.replaceChildren();const results=globalThis.findWineries(wineries,q).filter(w=>!country||countryName(w.country).toLocaleLowerCase('ru')===country.toLocaleLowerCase('ru'));
 if(!results.length){const empty=node('div','','empty');empty.append(node('h2',q.trim()||country?'Ничего не найдено':'Пока нет виноделен'));list.append(empty);return;}
 for(const w of results){const card=node('article','','entry'),content=node('div','','details');if(w.region)content.append(node('p',w.region,'meta'));content.append(node('h2',w.name));if(w.country)content.append(countryFlagButton(w.country));if(w.summary)content.append(node('p',w.summary,'notes'));
 const type={guide:'Винный гид',web:'Интернет',assistant:'Рекомендация ассистента',personal:'Личная заметка'}[w.sourceType];const caption=[type,w.source].filter(Boolean).join(' · ');
 if(w.url){const a=node('a',caption||'Источник');a.href=w.url;a.target='_blank';a.rel='noopener noreferrer';content.append(a);}else if(caption)content.append(node('p',caption,'meta'));
 const button=node('button','Редактировать','quiet edit');button.type='button';button.onclick=()=>openWinery(w);card.append(content,button);list.append(card);}
}
function openWinery(w){editingWinery=w?.id??null;wineryForm.reset();if(w)for(const [k,v] of Object.entries(w)){const field=wineryForm.elements.namedItem(k);if(field)field.value=v;}openCountryPicker('wineryCountry',w?.country);text($('wineryTitle'),w?'Редактировать винодельню':'Добавить винодельню');text($('wineryError'),'');$('removeWinery').hidden=!w;wineryEditor.showModal();}
function initCatalog(){
 initPhotoPicker();
 const field=(tag,id,label,parent)=>{const wrapper=node('label',label),input=node(tag,'');input.id=id;wrapper.append(input);parent.append(wrapper);return input;};
 field('select','wineCountryFilter','Страна',$('filterForm')).name='country';
 const makerFilter=field('select','wineryCountryFilter','Страна',$('wineryPanel'));
 $('wineryList').before(makerFilter.closest('label'));
 field('select','wineryCountry','Страна',wineryForm);
 const other=field('input','wineryCountryOther','Другая страна',wineryForm);other.maxLength=80;
 wineryForm.querySelector('header').after($('wineryCountry').closest('label'),other.closest('label'));
 $('closeWinery').onclick=()=>wineryEditor.close();$('winerySearch').oninput=renderWineries;$('wineryCountryFilter').onchange=renderWineries;
 wineryForm.onsubmit=async event=>{event.preventDefault();try{const w=globalThis.cleanWinery({...Object.fromEntries(new FormData(wineryForm)),country:readCountry('wineryCountry'),id:editingWinery??(globalThis.crypto?.randomUUID?.()??`${Date.now()}-${Math.random()}`)});await save(entries,editingWinery?wineries.map(x=>x.id===editingWinery?w:x):[w,...wineries]);$('winerySearch').value='';wineryEditor.close();say('Справка сохранена.');renderWineries();}catch(e){text($('wineryError'),e.message);}};
 $('removeWinery').onclick=async ()=>{if(!editingWinery||!confirm('Удалить справку о винодельне?'))return;try{await save(entries,wineries.filter(w=>w.id!==editingWinery));wineryEditor.close();say('Справка удалена.');renderWineries();}catch(e){text($('wineryError'),e.message);}};
 for(const b of document.querySelectorAll('[data-size]')) b.onclick=()=>{size=b.dataset.size;try{localStorage.setItem('vinoteka-density',size);}catch{}render();};
 $('filterForm').oninput=render;$('filterForm').onsubmit=e=>e.preventDefault();$('filterForm').onreset=()=>setTimeout(render,0);
 $('closeDetail').onclick=closeWineDetail;bindDetailSwipe($('wineDetail'),closeWineDetail);$('closePhoto').onclick=()=>$('photoDialog').close();$('photoDialog').onclose=()=>{const img=$('largePhoto');if(img.dataset.url)URL.revokeObjectURL(img.dataset.url);delete img.dataset.url;img.removeAttribute('src');};
}
function showPersonalInputs(){const hidden=form.elements.status.value==='wish';for(const name of ['rating10','notes','date'])form.elements[name].closest('label').hidden=hidden;}
let photoDraft=null;
function showPickedPhotos(draft){
 const previews=$('winePhotoPreviews');previews.replaceChildren();
 const items=draft?.items??[],disabled=!draft||draft.loading||!!draft.error||draft.submitting;
 $('chooseWinePhoto').disabled=disabled||items.length>=maxWinePhotos;
 text($('winePhotoCount'),`${items.length} из ${maxWinePhotos}`);
 items.forEach((item,index)=>{
  const tile=node('li','','editor-photo-item'),img=node('img','');img.alt=`Фото ${index+1}`;img.hidden=true;
  const placeholder=node('span','Предпросмотр недоступен','meta');tile.append(img,placeholder);
  const show=blob=>{if(blob&&img.isConnected&&photoDraft===draft){loadPhotoImage(img,blob);img.hidden=false;placeholder.hidden=true;}};
  if(index===0)tile.append(node('span','Основное','meta'));
  else addAction('Сделать основным',()=>draft.items.unshift(...draft.items.splice(index,1)));
  addAction('Удалить фото',()=>draft.items.splice(index,1));
  function addAction(label,action){
   const button=node('button',label,'quiet');button.type='button';button.disabled=disabled;
   button.onclick=()=>{action();$('winePhotoError').hidden=true;showPickedPhotos(draft);};tile.append(button);
  }
  previews.append(tile);
  if(item.file||item.blob)show(item.file??item.blob);
  else readWinePhoto(item.id,draft.owner).then(show).catch(()=>{});
 });
}
function photoWarning(message=''){const warning=$('winePhotoError');text(warning,message);warning.hidden=!message;}
function photoChoices(open){$('winePhotoOptions').hidden=!open;$('chooseWinePhoto').setAttribute('aria-expanded',String(open));}
function initPhotoPicker(){
 $('chooseWinePhoto').onclick=()=>photoChoices($('winePhotoOptions').hidden);
 $('openWineGallery').onclick=()=>$('winePhoto').click();$('openWineCamera').onclick=()=>$('wineCamera').click();
 for(const id of ['winePhoto','wineCamera'])$(id).onchange=e=>{
  const files=[...e.target.files];e.target.value='';const draft=photoDraft;
  if(!files.length||!draft||draft.loading||draft.error||draft.submitting)return;
  let invalid=false,full=false;
  for(const file of files){
   if(!file.type.startsWith('image/')||file.size>25_000_000){invalid=true;continue;}
   if(draft.items.length===maxWinePhotos){full=true;continue;}
   draft.items.push({id:crypto.randomUUID(),file});
  }
  photoWarning(invalid?'Выбери изображение до 25 МБ.':full?'В карточке может быть не больше трёх фото.':'');
  showPickedPhotos(draft);photoChoices(false);
  if(!$('chooseWinePhoto').disabled)$('chooseWinePhoto').focus({preventScroll:true});
 };
 editor.addEventListener('close',()=>{if(!editor.open){photoDraft=null;showPickedPhotos(null);}});
}
function openEditor(entry){
 editing=entry?.id??null;const owner=cloudSession?.user.id,loading=!!entry&&!owner&&!entry.photoIds;
 const draft=photoDraft={base:entry??null,owner,loading,items:entry&&!loading?winePhotoRefs(entry,owner).map(id=>({id})):[]};
 form.reset();photoChoices(false);photoWarning(loading?'Загружаем фото…':'');showPickedPhotos(draft);
 for(const k of Object.keys(fields)){const input=form.elements.namedItem(k);if(input)input.value=entry?.[k]??'';}
 const tastingInput=form.elements.namedItem('tastingTags');if(tastingInput)tastingInput.value=entry?.tastingTags?.join(', ')??'';
 openCountryPicker('wineCountry',entry?.country);form.elements.status.value=entry?.status??(tab==='wish'?'wish':'tasted');form.elements.status.onchange=showPersonalInputs;showPersonalInputs();
 text($('formTitle'),entry?'Редактировать запись':'Новое вино');$('remove').hidden=!entry;text($('formError'),'');editor.showModal();editor.scrollTop=0;
 if(loading)readWinePhoto(entry.id,owner).then(blob=>{if(blob)draft.items.push({id:crypto.randomUUID(),blob});}).catch(()=>{draft.error='Не удалось открыть сохранённое фото. Открой карточку заново.';}).finally(()=>{
  if(photoDraft===draft&&editor.open){draft.loading=false;photoWarning(draft.error);showPickedPhotos(draft);}
 });
}
form.onsubmit=async event=>{
 event.preventDefault();const draft=photoDraft,button=form.querySelector('[type=submit]');
 if(!draft||draft.submitting)return;
 if(draft.loading||draft.error||saving){text($('formError'),draft.error||'Дождись завершения сохранения или загрузки.');return;}
 draft.submitting=true;button.disabled=true;text($('formError'),'');photoChoices(false);showPickedPhotos(draft);
 const {base:old,owner,items}=draft,id=editing;
 try{
  const raw=Object.fromEntries(new FormData(form)),stamp=raw.status==='tasted'?(old?.status==='tasted'?old.tastedAt:new Date().toISOString()):'';
  raw.tastingTags=raw.tastingTags?.split(/[,\r\n]/)??old?.tastingTags;
  const entry=clean({...raw,catalogId:old?.catalogId??'',country:readCountry('wineCountry'),tastedAt:stamp,photoIds:items.map(item=>item.id),id:id??(globalThis.crypto?.randomUUID?.()??`${Date.now()}-${Math.random().toString(36).slice(2)}`)});
  const photos=new Map();for(const {id,file,blob} of items){if(file||blob)photos.set(id,file?await preparePhoto(file):blob);}
  if(photoDraft!==draft||!editor.open)return;
  if(cloudSession?.user.id!==owner)throw Error('Аккаунт изменился.');
  if(owner){if(!await saveAccountWine(old,entry,photos))return;}else await saveLocalCard(entry,id,photos);
  tab=entry.status;if(photoDraft===draft&&editor.open)editor.close();say(owner?'Запись сохранена на устройстве.':'Запись сохранена.');render();
 }catch(e){if(photoDraft===draft)text($('formError'),e.message||'Не удалось сохранить запись.');}
 finally{draft.submitting=false;button.disabled=false;if(photoDraft===draft&&editor.open)showPickedPhotos(draft);}
};
$('remove').onclick=async ()=>{if(!editing||!confirm('Удалить эту запись из журнала?'))return;try{await save(entries.filter(e=>e.id!==editing));editor.close();say('Запись удалена.');render();}catch(e){text($('formError'),e.message);}};
for(const b of document.querySelectorAll('[data-tab]'))b.onclick=()=>{tab=b.dataset.tab;say('');render();};$('add').onclick=()=>tab==='wineries'?openWinery():tab==='catalog'?openSubmitCatalog():openEditor();$('closeEditor').onclick=()=>editor.close();$('backup').onclick=()=>{text($('backupStatus'),'');backup.showModal();};$('closeBackup').onclick=()=>backup.close();
$('export').onclick=()=>{const link=node('a',''),wines=entries.map(({photoId,photoIds,...entry})=>entry);const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,entries:wines,wineries,countries},null,2)],{type:'application/json'}));link.href=url;link.download='vinoteka-backup.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
function uniqueIncoming(incoming,existing){const ids=new Set(existing.map(e=>e.id));return incoming.filter(e=>!ids.has(e.id)&&ids.add(e.id));}
$('importFile').onchange=async event=>{const file=event.target.files[0];if(!file)return;try{if(file.size>8_000_000)throw Error('Файл больше 8 МБ');const raw=JSON.parse(await file.text());const fresh=uniqueIncoming(decode(raw,true),entries),newWineries=uniqueIncoming(decodeWineries(raw),wineries),known=decodeCountries(raw);if(fresh.length||newWineries.length||known.length)await save([...fresh,...entries],[...newWineries,...wineries],[...countries,...known]);render();text($('backupStatus'),`Добавлено вин: ${fresh.length}. Виноделен: ${newWineries.length}.`);}catch(e){text($('backupStatus'),`Не удалось импортировать файл. ${e.message}`);}finally{event.target.value='';}};
function initGrapeSuggestions(){
 for(const field of document.querySelectorAll('[data-grape-suggestions]')){
  const input=field.querySelector('input'),dialog=input.closest('dialog');
  const clear=mountGrapeSuggestions(input,field.querySelector('.grape-options'),prefix=>cloud.grapeSuggestions(prefix),()=>dialog.open&&!input.closest('[hidden]'));
  dialog.addEventListener('close',clear);
 }
}
document.addEventListener('DOMContentLoaded',()=>{load();initCatalog();initSharedCatalog();initAccount();initGrapeSuggestions();render();});if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>say('Офлайн-режим недоступен.'));
