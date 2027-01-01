const {test}=require('node:test');const a=require('node:assert/strict');
const outbox=()=>require('../outbox.js');
const j=(...entries)=>({version:1,entries,wineries:[],countries:[]});
const wine=(name,id='one',photoId='')=>({id,name,photoId});
test('a stale editor cannot silently replace a newer pending version',()=>{
 const {stageWine}=outbox(),base=wine('Old'),first=stageWine(undefined,'a',base,wine('First edit'));
 a.throws(()=>stageWine(first,'b',base,wine('Second edit')),{name:'VinotekaLocalConflict'});
});
test('successive local saves retain the original server base and photo after a restart',()=>{
 const {stageWine,overlayWines,pendingPhotoIds}=outbox(),base=wine('Old'),first=wine('New','one','photo'),last=wine('Latest','one','photo');
 const staged={token:'a',next:first,base,prior:[],photo:true}; // v17's already-persisted operation.
 const resumed=stageWine(structuredClone(staged),'b',first,last);
 a.deepEqual(resumed.base,base);a.deepEqual(resumed.next,last);a.deepEqual(pendingPhotoIds(resumed),['photo']);
 a.deepEqual(overlayWines(j(base),[resumed]).entries,[last]);
});
test('outbox reuses pending uploads by ID and drops removed photos',()=>{
 const {stageWine,pendingPhotoIds,mergeWine}=outbox();
 const gallery=(...photoIds)=>({...wine('Wine','one',photoIds[0]??''),photoIds});
 const base=gallery('public'),first=gallery('public','one','removed'),latest=gallery('two','one','public');
 const staged=stageWine(undefined,'a',base,first,['one','removed']);
 const resumed=stageWine(structuredClone(staged),'b',structuredClone(first),latest,['two']);
 a.deepEqual(pendingPhotoIds(resumed),['two','one']);
 a.equal(mergeWine(j(structuredClone(base)),resumed).state,'write');
 a.equal(mergeWine(j(structuredClone(latest)),resumed).state,'done');
 a.equal(mergeWine(j(gallery('public','two','one')),resumed).state,'conflict');
});
test('different remote edits are preserved; conflicting writes are held, and replays are idempotent',()=>{
 const {stageWine,mergeWine}=outbox(),base=wine('Old'),next=wine('New'),peer=wine('Peer','two');
 const op=stageWine(undefined,'a',base,next);
 a.deepEqual(mergeWine(j(base,peer),op).journal.entries,[next,peer]);
 a.equal(mergeWine(j(wine('Other device'),peer),op).state,'conflict');
 a.equal(mergeWine(j(next,peer),op).state,'done');
});
test('acknowledging a write in flight does not discard a newer edit',()=>{
 const {stageWine,ackWine,mergeWine}=outbox(),base=wine('Old'),next=wine('New'),latest=wine('Latest');
 const first=stageWine(undefined,'a',base,next),second=stageWine(first,'b',next,latest);
 const rest=ackWine(second,first);
 a.equal(rest.token,'b');a.deepEqual(rest.base,next);a.deepEqual(mergeWine(j(next),rest).journal.entries,[latest]);
 a.equal(ackWine(first,first),null);
});
test('a successful earlier write with a lost response can be recognized after a newer local save',()=>{
 const {stageWine,mergeWine}=outbox(),base=wine('Old'),next=wine('New'),latest=wine('Latest');
 const first=stageWine(undefined,'a',base,next),second=stageWine(first,'b',next,latest);
 a.deepEqual(mergeWine(j(next),second).journal.entries,[latest]);
});
