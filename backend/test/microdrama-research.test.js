import assert from 'node:assert/strict'
import {once} from 'node:events'
import {test} from 'node:test'
import {createApp} from '../src/app.js'
import {openStore} from '../src/store.js'
import {filterCatalog,normalizeSearchResults,makeResearchSearch} from '../src/microdrama-research.js'
test('chart filter selects genre and platform without fake ranks',()=>{
 const fantasy=filterCatalog({genre:'Fantasy',platform:'NetShort'}); assert.ok(fantasy.length>0)
 assert.ok(fantasy.every(s=>s.genreTags.includes('Fantasy')&&Number.isInteger(s.rank)&&s.observedAt))
 assert.equal(filterCatalog({platform:'ReelShort'}).length,0)
 assert.equal(filterCatalog({q:'hydra'}).length,1)
})
test('search returns only official title candidates and preserves no rank',async()=>{
 let called
 const search=makeResearchSearch({key:'test',fetchImpl:async (url, options)=>{called={url,options};return {ok:true,json:async()=>({web:{results:[
 {title:'Drama | NetShort',url:'https://netshort.com/full-episodes/drama?ref=abc'},
 {title:'Fake',url:'https://netshort.com.fake.test/full-episodes/drama'},
 {title:'Chart',url:'https://netshort.com/toplist/trending-short-dramas'}]}})}}})
 const results=await search({genre:'Fantasy',platform:'NetShort',q:'rebirth',country:'IN'})
 assert.equal(results.length,1);assert.equal(results[0].rank,null);assert.equal(results[0].sourceUrl,'https://netshort.com/full-episodes/drama')
 assert.match(called.url,/Fantasy/);assert.match(called.url,/country=IN/);assert.ok(!called.url.includes('test'))
 assert.equal(normalizeSearchResults([], 'Not a platform', 'Fantasy').length,0)
})
async function api(t,enabled,search){
 const store=openStore(':memory:')
 const app=createApp({store,researchEnabled:enabled,researchSearch:search,frontendOrigin:'http://localhost:5173',verifyIdToken:async token=>({uid:token,email:token+'@example.test',name:token,email_verified:true,firebase:{sign_in_provider:'google.com'}})})
 const server=app.listen(0,'127.0.0.1');await once(server,'listening')
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));store.close()})
 return async(method,route,body,token='user')=>{
 const r=await fetch('http://127.0.0.1:'+server.address().port+'/api'+route,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()}
 }
}
test('research is authenticated and off by default/config',async t=>{
 const request=await api(t,false,null)
 assert.equal((await request('GET','/research/catalog')).status,404)
 assert.equal((await request('GET','/me')).data.microdramaResearchEnabled,false)
})
test('offline catalog and explicit opt-in, bounded web search',async t=>{
 let calls=0
 const request=await api(t,true,async f=>{calls++;assert.equal(f.genre,'Revenge');return [{title:'Fixture',rank:null}]})
 assert.equal((await request('GET','/research/catalog',null,null)).status,401)
 const result=await request('GET','/research/catalog?genre=Revenge')
 assert.equal(result.status,200);assert.ok(result.data.results.every(r=>r.genreTags.includes('Revenge')))
 assert.equal((await request('GET','/me')).data.microdramaResearchEnabled,true)
 const body={genre:'Revenge',platform:'NetShort',country:'IN'}
 assert.equal((await request('POST','/research/discover',body)).status,400); assert.equal(calls,0)
 assert.equal((await request('POST','/research/discover',{...body,platform:'All platforms',confirmSearch:true})).status,400)
 for(let i=0;i<5;i++)assert.equal((await request('POST','/research/discover',{...body,confirmSearch:true})).status,200)
 assert.equal((await request('POST','/research/discover',{...body,confirmSearch:true})).status,429);assert.equal(calls,5)
})
