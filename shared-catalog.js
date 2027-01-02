'use strict';
(() => {
 const country=v=>(globalThis.countryName??(typeof require==='function'?require('./catalog.js').countryName:x=>x))(v);
 const norm=v=>String(v??'').trim().toLocaleLowerCase('ru').replaceAll('ё','е');
 const cleanText=(v,max)=>String(v??'').trim().slice(0,max);
 function catalogSubmission(e){
  const score=e.score===''||e.score==null?null:Number(e.score);
  return {publication_state:'pending',name:cleanText(e.name,160),brand:cleanText(e.brand,120),winery:cleanText(e.winery,120),country:cleanText(e.country,80),region:cleanText(e.region,120),vintage:/^\d{4}$/.test(e.year)?e.year:'',style:cleanText(e.style,16),wine_type:cleanText(e.wineType,80),grape:cleanText(e.grape,120),guide:cleanText(e.guide,120),guide_score:Number.isInteger(score)&&score>=0&&score<=100?score:null,guide_source:/^https?:\/\//i.test(e.source??'')?cleanText(e.source,600):''};
 }
 function searchSharedWines(rows,f){return rows.filter(w=>{
  const hay=norm([w.name,w.brand,w.winery,country(w.country),w.region,w.vintage,w.style,w.wine_type,w.grape].join(' '));
  return norm(f.query).split(/\s+/).every(word=>hay.includes(word))&&(!f.country||norm(country(w.country))===norm(f.country))&&(!f.style||norm(w.style)===norm(f.style))&&(!f.type||norm(w.wine_type)===norm(f.type))&&(!f.minScore||(w.guide_score!=null&&w.guide_score>=Number(f.minScore)));
 });}
 if(typeof module!=='undefined'&&module.exports){module.exports={catalogSubmission,searchSharedWines};return;}
 let owner=null,rows=[],ready=false,loading=false,error='',generation=0;
 function reset(id){owner=id;rows=[];ready=false;loading=false;error='';generation++;}
 async function refresh(){
  const id=cloudSession?.user.id;if(!id||loading)return;
  const ticket=++generation;loading=true;error='';display();
  try{const session=await activeSession(),all=[];for(let offset=0;;offset+=100){const page=await cloud.listCatalog(session,100,offset);if(ticket!==generation||cloudSession?.user.id!==id)return;if(!Array.isArray(page))throw Error();all.push(...page);if(page.length<100)break;}rows=all;ready=true;}
  catch{if(ticket===generation)error='Не удалось загрузить каталог. Проверь интернет и обнови список.';}
  finally{if(ticket===generation){loading=false;if(tab==='catalog')display();}}
 }
 function display(){
  const id=cloudSession?.user.id??null;if(owner!==id)reset(id);
  const list=$('sharedList'),filters=$('sharedFilters');list.replaceChildren();filters.hidden=!id;$('refreshShared').hidden=!id;
  if(!id){text($('sharedStatus'),'Войди, чтобы открыть общий каталог.');return;}
  text($('sharedStatus'),error||(loading?'Загружаем каталог…':!ready?'':'В каталоге только опубликованные карточки.'));
  options('sharedCountry',[...new Set(rows.map(w=>country(w.country)))].sort((a,b)=>a.localeCompare(b,'ru')));options('sharedStyle',rows.map(w=>w.style));options('sharedType',rows.map(w=>w.wine_type));
  if(!ready){if(!loading&&!error)void refresh();return;}
  const result=searchSharedWines(rows,Object.fromEntries(new FormData(filters)));
  if(!result.length){list.append(node('p',rows.length?'Ничего не найдено.':'Пока нет опубликованных вин.','empty'));return;}
  for(const w of result){
   const card=node('article','','entry'),content=node('div','','details');const heading=node('h2',w.name);if(w.country)heading.append(countryFlagButton(country(w.country)));content.append(heading);if(w.brand)content.append(node('p',w.brand,'wine-brand'));if(w.winery)content.append(node('p',`Производитель: ${w.winery}`,'meta'));
   appendWineCardSummary(content,w.region,w.vintage,w.grape);
   const type=[w.style,w.wine_type].filter(Boolean).join(' · ');if(type)content.append(node('p',type,'meta'));
   if(w.guide_score!==null&&w.guide_score!==undefined)content.append(node('p',`Оценка гида: ${w.guide_score}/100${w.guide?' · '+w.guide:''}`,'meta'));
   if(/^https?:\/\//i.test(w.guide_source??'')){const a=node('a','Источник');a.href=w.guide_source;a.target='_blank';a.rel='noopener noreferrer';content.append(a);}
   const existing=entries.find(e=>e.catalogId===w.id||[e.name,e.winery,e.country,e.region,e.year].map(norm).join('\u0000')===[w.name,w.winery,country(w.country),w.region,w.vintage].map(norm).join('\u0000')),button=node('button',existing?(existing.status==='tasted'?'В моих винах':'В рекомендациях'):'В рекомендации','quiet');button.type='button';button.disabled=!!existing;
   button.onclick=async()=>{if(saving)return;if(pendingWines.length){say('Сначала дождись синхронизации карточек.');return;}saving=true;button.disabled=true;const id=cloudSession?.user.id;let written=false;try{const session=await activeSession();const r=await cloud.recommend(session,w.id);if(!['added','already_tasted','already_recommended'].includes(r))throw Error();written=true;await showCloudJournal(await cloud.readJournal(session),session.user.id);if(tab==='catalog')display();say(r==='added'?'Вино добавлено в «Рекомендации».':'Вино уже есть в дневнике.');}catch{if(cloudSession?.user.id===id)say(written?'Запись добавлена. Обнови дневник через «Аккаунт».':'Не удалось добавить вино. Можно повторить.');button.disabled=false;}finally{saving=false;}};
   content.append(button);card.append(content);list.append(card);
  }
 }
 function openSubmit(){
  if(!cloudSession){$('account').click();return;}
  const picker=$('shareWineChoice');picker.replaceChildren(new Option('Выбери вино',''));for(const e of entries)picker.add(new Option([e.name,e.brand,e.year,e.winery].filter(Boolean).join(' · '),e.id));
  text($('shareWineStatus'),entries.length?'':'Сначала добавь вино в личный дневник.');$('sendSharedWine').disabled=!entries.length;$('shareWineDialog').showModal();
 }
 function init(){
  $('sharedFilters').oninput=display;$('sharedFilters').onsubmit=e=>e.preventDefault();$('sharedFilters').onreset=()=>setTimeout(display,0);$('refreshShared').onclick=refresh;
  $('closeShareWine').onclick=()=>$('shareWineDialog').close();
  $('shareWineForm').onsubmit=async e=>{e.preventDefault();const wine=entries.find(x=>x.id===$('shareWineChoice').value);if(!wine||!cloudSession||saving)return;
   const button=$('sendSharedWine');button.disabled=true;saving=true;try{await cloud.submitCatalog(await activeSession(),catalogSubmission(wine));$('shareWineDialog').close();say('Карточка отправлена на проверку. После одобрения она появится в каталоге.');}
   catch{text($('shareWineStatus'),'Не удалось отправить карточку. Личная запись не изменилась.');}finally{saving=false;button.disabled=false;}
  };
 }
 Object.assign(globalThis,{renderSharedCatalog:display,openSubmitCatalog:openSubmit,initSharedCatalog:init});
})();
