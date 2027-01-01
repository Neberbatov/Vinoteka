'use strict';
(() => {
 const norm=value=>String(value??'').trim().toLocaleLowerCase('ru').replaceAll('ё','е');
 const collator=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
 const personalRating=e=>e.rating10??(e.rating?String(Number(e.rating)*2):'');
 const defaults=['Россия','Италия','Франция','Германия','Португалия','ЮАР','Чили','Аргентина'];
 const codes='AW AF AO AI AX AL AD AE AR AM AS AQ TF AG AU AT AZ BI BE BJ BQ BF BD BG BH BS BA BL BY BZ BM BO BR BB BN BT BV BW CF CA CC CH CL CN CI CM CD CG CK CO KM CV CR CU CW CX KY CY CZ DE DJ DM DK DO DZ EC EG ER EH ES EE ET FI FJ FK FR FO FM GA GB GE GG GH GI GN GP GM GW GQ GR GD GL GT GF GU GY HK HM HN HR HT HU ID IM IN IO IE IR IQ IS IL IT JM JE JO JP KZ KE KG KH KI KN KR KW LA LB LR LY LC LI LK LS LT LU LV MO MF MA MC MD MG MV MX MH MK ML MT MM ME MN MP MZ MR MS MQ MU MW MY YT NA NC NE NF NG NI NU NL NO NP NR NZ OM PK PA PN PE PH PW PG PL PR KP PT PY PS PF QA RE RO RU RW SA SD SN SG GS SH SJ SB SL SV SM SO PM RS SS ST SR SK SI SE SZ SX SC SY TC TD TG TH TJ TK TM TL TO TT TN TR TV TW TZ UG UA UM UY US UZ VA VC VE VG VI VN VU WF WS YE ZA ZM ZW'.split(' ');
 const names=new Intl.DisplayNames(['ru'],{type:'region'}),english=new Intl.DisplayNames(['en'],{type:'region'});
 const aliases=new Map(codes.flatMap(code=>[[norm(names.of(code)),code],[norm(english.of(code)),code]]));
 aliases.set('юар','ZA');aliases.set('сша','US');aliases.set('великобритания','GB');
 const codeFor=v=>aliases.get(norm(v));
 const countryName=v=>{const s=String(v??'').trim().replace(/\s+/g,' '),code=codeFor(s);return code==='ZA'?'ЮАР':code?names.of(code):s;};
 const countryFlag=v=>{const code=codeFor(v);return code?String.fromCodePoint(...[...code].map(c=>127397+c.charCodeAt(0))):'🌐';};
 function countryCatalog(records,previous=[],threshold=3){
  const found=new Map(defaults.map(x=>[norm(x),x])),count=new Map();
  for(const x of previous){const c=countryName(x);if(c)found.set(norm(c),c);}
  for(const r of records){const c=countryName(r.country),key=norm(c);if(!key||found.has(key))continue;if(!count.has(key))count.set(key,{name:c,ids:new Set()});count.get(key).ids.add(r.id);}
  for(const [k,v] of count)if(v.ids.size>=threshold)found.set(k,v.name);
  return [...found.values()].sort((a,b)=>a==='Россия'?-1:b==='Россия'?1:collator.compare(a,b));
 }
 function changeTasted(entry,at){return entry.status==='tasted'?{...entry,status:'wish',tastedAt:''}:{...entry,status:'tasted',tastedAt:at};}
 function selectWines(entries,section,f={}){
  const query=norm(f.query);
  return entries.filter(e=>{
   if(section!=='search'&&e.status!==section)return false;
   if(!['name','brand','winery','region'].every(k=>norm(e[k]).includes(norm(f[k]))))return false;
   if(!['style','wineType'].every(k=>!norm(f[k])||norm(e[k])===norm(f[k])))return false;
   if(f.country&&norm(countryName(e.country))!==norm(countryName(f.country)))return false;
   const rating=personalRating(e);
   if(norm(f.rating)&&(!rating||Number(rating)!==Number(f.rating)))return false;
   if(norm(f.maxPrice)&&(!e.price||Number(e.price)>Number(f.maxPrice)))return false;
   return !query||['name','brand','winery','country','region','style','wineType','grape','year','notes','guide','guideNotes'].some(k=>norm(e[k]).includes(query));
  }).sort((a,b)=>collator.compare(a.name,b.name));
 }
 const api={selectWines,personalRating,countryName,countryFlag,countryCatalog,changeTasted};if(typeof module!=='undefined'&&module.exports)module.exports=api;else Object.assign(globalThis,api);
})();
