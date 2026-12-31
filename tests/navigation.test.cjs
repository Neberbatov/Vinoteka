const {test}=require('node:test');const assert=require('node:assert/strict');const {readFileSync}=require('node:fs');const {join}=require('node:path');
test('only the four active tabs are shown; catalogue search and journal filters remain',()=>{
 const html=readFileSync(join(__dirname,'../index.html'),'utf8');
 assert.deepEqual([...html.matchAll(/data-tab="([^"]+)"/g)].map(m=>m[1]),['tasted','wish','wineries','catalog']);
 assert.doesNotMatch(html,/id="searchPanel"/);
 assert.match(html,/id="sharedFilters"/);assert.match(html,/id="filterForm"/);assert.match(html,/id="winerySearch"/);
});
