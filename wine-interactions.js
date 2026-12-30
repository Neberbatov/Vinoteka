'use strict';
(() => {
function countryFlagButton(country){
 const wrap=document.createElement('span');wrap.className='country-mark';
 if(!country){wrap.textContent='—';return wrap;}
 const label=document.createElement('span'),b=document.createElement('button');label.hidden=true;label.textContent=countryName(country);b.type='button';b.textContent=countryFlag(country);b.setAttribute('aria-label',`Страна: ${label.textContent}`);b.setAttribute('aria-expanded','false');
 b.onclick=()=>{label.hidden=!label.hidden;b.setAttribute('aria-expanded',String(!label.hidden));};wrap.append(b,label);return wrap;
}
function tastingButton(tasted,onTap,onHold){
 const b=document.createElement('button');b.type='button';b.className=`taste-button ${tasted?'is-tasted':'is-wish'}`;b.setAttribute('aria-label',tasted?'Пробовал: показать дату. Удерживай 3 секунды для отмены':'Пробовал: удерживай 3 секунды');
 const icon=document.createElement('span');icon.className='taste-icon';icon.setAttribute('aria-hidden','true');if(tasted)icon.textContent='✓';else icon.innerHTML='<svg viewBox="0 0 32 32" focusable="false"><path class="wine-fill" d="M10 10h12v2c0 4-2 6-6 6s-6-2-6-6z"/><path class="wine-glass" d="M9 4h14v8c0 5-3 8-7 8s-7-3-7-8zM16 20v7m-5 1h10"/></svg>';b.append(icon);if(!tasted){const spill=document.createElement('span');spill.className='wine-spill';spill.setAttribute('aria-hidden','true');b.append(spill);}
 let timer=0,held=false,point;
 const cancel=()=>{clearTimeout(timer);timer=0;point=null;b.classList.remove('holding');};
 const start=()=>{if(timer)return;held=false;b.classList.add('holding');timer=setTimeout(()=>{held=true;cancel();if(b.isConnected&&b.closest('dialog')?.open)onHold();},3000);};
 b.onpointerdown=e=>{if(e.button!==0||!e.isPrimary)return;point=[e.clientX,e.clientY];b.setPointerCapture(e.pointerId);start();};
 b.onpointermove=e=>{if(point&&Math.hypot(e.clientX-point[0],e.clientY-point[1])>20)cancel();};
 b.onpointerup=b.onpointercancel=b.onlostpointercapture=b.onblur=cancel;
 b.onkeydown=e=>{if((e.key===' '||e.key==='Enter')&&!e.repeat){e.preventDefault();start();}};
 b.onkeyup=e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();cancel();if(!held)onTap();}};
 b.onclick=()=>{if(!held)onTap();held=false;};
 b.oncontextmenu=e=>e.preventDefault();
 return b;
}
function bindDetailSwipe(dialog,back){
 let start;
 dialog.addEventListener('touchstart',e=>{const t=e.touches[0];start=e.touches.length===1&&!e.target.closest('button,a,input')?[t.clientX,t.clientY]:null;},{passive:true});
 dialog.addEventListener('touchcancel',()=>{start=null;},{passive:true});
 dialog.addEventListener('touchend',e=>{if(!start)return;const t=e.changedTouches[0];const dx=t.clientX-start[0],dy=t.clientY-start[1];start=null;if(dx>65&&dx>Math.abs(dy)*1.6)back();},{passive:true});
}
Object.assign(globalThis,{countryFlagButton,tastingButton,bindDetailSwipe});
})();
