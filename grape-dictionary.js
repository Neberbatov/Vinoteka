'use strict';
(() => {
 const percentage=String.raw`\d{1,3}(?:[.,]\d+)?\s*%`;
 const leading=new RegExp(String.raw`^\s*(?:${percentage}\s*)?`);
 const trailing=new RegExp(String.raw`\s*(?:\(?${percentage}\)?)?\s*$`);
 function separator(value,i){
  return /[;/+\n]/.test(value[i])||value[i]===','&&!(i>0&&/\d/.test(value[i-1])&&/^\d+\s*%/.test(value.slice(i+1)));
 }
 function grapeInputPart(value,caret){
  let start=caret,end=caret;
  while(start>0&&!separator(value,start-1))start--;
  while(end<value.length&&!separator(value,end))end++;
  const part=value.slice(start,end);
  start+=part.match(leading)[0].length;
  end=Math.max(start,end-part.match(trailing)[0].length);
  return {start,end,prefix:value.slice(start,Math.min(end,Math.max(start,caret))).trim()};
 }
 function mountGrapeSuggestions(input,results,lookup,active,delay=180){
  let generation=0,timer,cancelWait;
  function clear(){generation++;clearTimeout(timer);cancelWait?.();cancelWait=null;results.replaceChildren();}
  async function refresh(){
   clear();
   const version=generation,value=input.value,caret=input.selectionStart??value.length;
   const {start,end,prefix}=grapeInputPart(value,caret);
   if(!prefix||!active())return;
   await new Promise(resolve=>{cancelWait=resolve;timer=setTimeout(resolve,delay);});
   if(version!==generation||!active())return;
   cancelWait=null;
   let names;
   try{names=await lookup(prefix);}catch{return;}
   if(version!==generation||!active()||input.value!==value||!Array.isArray(names))return;
   for(const name of names.slice(0,8)){
    if(typeof name!=='string'||!name.trim()||value.length-(end-start)+name.length>(input.maxLength>0?input.maxLength:120))continue;
    const button=input.ownerDocument.createElement('button');
    button.type='button';button.textContent=name;
    button.addEventListener('click',()=>{
     if(version!==generation||!active()||input.value!==value)return;
     input.value=value.slice(0,start)+name+value.slice(end);
     input.setSelectionRange(start+name.length,start+name.length);
     clear();input.focus();
    });
    results.append(button);
   }
   if(results.firstChild){
    const source=input.ownerDocument.createElement('a');
    source.textContent='Источник: Винофан';source.href='https://www.vinofan.ru/inf/grapesorts/all/';
    source.target='_blank';source.rel='noopener noreferrer';results.append(source);
   }
  }
  input.addEventListener('input',refresh);
  input.addEventListener('click',refresh);
  input.addEventListener('keyup',event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key))void refresh();});
  return clear;
 }
 const api={grapeInputPart,mountGrapeSuggestions};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;else Object.assign(globalThis,api);
})();
