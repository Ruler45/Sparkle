import { canAccessResearch } from './project-access.js'
// Private research discovery: metadata only. Never retrieves a video stream.
const chartUrl = 'https://netshort.com/toplist/trending-short-dramas'
const observedAt = '2026-12-24T17:56:00Z'
export const genres = ['All genres','Romance','Revenge','Family drama','Thriller','Horror','Fantasy','System / progression','Underdog','Comedy','Mystery','Crime','Historical','Science fiction']
export const platforms = Object.freeze({ 'ReelShort':'reelshort.com', 'NetShort':'netshort.com', 'DramaBox':'dramabox.com', 'GoodShort':'goodshort.com', 'ShortMax':'shortmax.com' })
const snapshot = [
  ['Every Night, the Black Snake Takes What He Wants',['Fantasy','Romance']],
  ['I OWE HIM $20 MILLION',['Family drama','Underdog']],
  ['Stripped of Riches: Traitor Sons',['Revenge','Family drama']],
  ['My Broke Groom Is a Billionaire',['Romance','Family drama','Underdog']],
  ['HORROR GAME3：Strip Under the Big Top',['Horror','Fantasy','Romance','Thriller']],
  ['$50 Allowance from My Billionaire Husband',['Romance','Family drama','Revenge']],
  ['Alert! Dragon Lord Unleashed',['Fantasy','Underdog','Romance']],
  ['No Thanks, Next!',['Revenge','Underdog','Romance']],
  ['My Wife Kicked Me Out, Then Begged Me to Come Back',['Revenge','Family drama','Underdog']],
  ['From F-Rank Snake to SSS-Rank Hydra King',['Fantasy','System / progression','Underdog']],
  ['OMG! The Godfather Found a Superpowered Daughter?',['Fantasy','Crime','Family drama']],
  ['My Love Left Me on the Death Roller Coaster',['Thriller','Family drama','Revenge']],
].map(([title,genreTags],i)=>({id:'netshort-20261224-'+(i+1), title, platform:'NetShort', sourceUrl:chartUrl, rank:i+1, genreTags, observedAt, evidenceType:'dated_chart', tagsInferred:true}))
export function filterCatalog({genre='All genres',platform='All platforms',q=''}={}) {
  const query=q.trim().toLowerCase()
  return snapshot.filter(s=>(genre==='All genres'||s.genreTags.includes(genre))&&(platform==='All platforms'||s.platform===platform)&&(!query||[s.title,...s.genreTags].join(' ').toLowerCase().includes(query)))
}
const safeUrl = (url,domain) => {
  try { const u=new URL(url); return u.protocol==='https:'&&!u.username&&!u.password&&(u.hostname===domain||u.hostname.endsWith('.'+domain)) } catch { return false }
}
const clean = s=>String(s||'').replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim()
export function normalizeSearchResults(rows,platform,genre) {
  const domain=platforms[platform]; if(!domain)return []
  const seen=new Set()
  return (Array.isArray(rows)?rows:[]).flatMap(r=>{
    if(!safeUrl(r?.url,domain))return []
    const u=new URL(r.url)
    if(!/\/(?:movies?|full-episodes|drama|series|book|show|video)\//i.test(u.pathname))return []
    u.search='';u.hash=''
    const sourceUrl=u.href
    if(seen.has(sourceUrl))return []
    const title=clean(r.title).split(/\s+(?:\||—|–)\s+/)[0].slice(0,180)
    if(title.length<4)return []
    seen.add(sourceUrl)
    return [{id:sourceUrl,title,platform,sourceUrl,rank:null,genreTags:genre==='All genres'?[]:[genre],tagsInferred:true,observedAt:new Date().toISOString(),evidenceType:'search_candidate'}]
  }).slice(0,12)
}
export function makeResearchSearch({key=process.env.BRAVE_SEARCH_API_KEY,fetchImpl=globalThis.fetch}={}) {
  if(!key)return null
  return async ({genre,platform,q,country})=>{
    const params=new URLSearchParams({q:['site:'+platforms[platform],genre==='All genres'?'':genre,q,'trending microdrama short drama episodes'].filter(Boolean).join(' '),country,count:'20',safesearch:'moderate'})
    const response=await fetchImpl('https://api.search.brave.com/res/v1/web/search?'+params,{headers:{Accept:'application/json','X-Subscription-Token':key},signal:AbortSignal.timeout(20000)})
    if(!response.ok)throw new Error('Search provider returned '+response.status)
    const data=await response.json()
    return normalizeSearchResults(data?.web?.results,platform,genre)
  }
}
export function registerMicrodramaResearch(app,{enabled, search, json, HttpError, maxDailyCalls=10}) {
  const perUser=new Map(); let globalCount=0; let day=''
  function guard(req) { if(!enabled)throw new HttpError(404,'Research is not enabled.'); if(!req.user?.id)throw new HttpError(401,'Sign in to continue.'); if(!canAccessResearch(req.user))throw new HttpError(403,'Researcher or admin access is required.') }
  function filters(raw) {
    const genre=typeof raw?.genre==='string'?raw.genre:'All genres'
    const platform=typeof raw?.platform==='string'?raw.platform:'All platforms'
    const q=typeof raw?.q==='string'?raw.q.trim():''
    const country=typeof raw?.country==='string'?raw.country.toUpperCase():'ALL'
    if(!genres.includes(genre)||!['All platforms',...Object.keys(platforms)].includes(platform)||q.length>100||!['ALL','IN','US','GB','CA','AU'].includes(country))throw new HttpError(400,'Choose valid research filters.')
    return {genre,platform,q,country}
  }
  app.get('/api/research/catalog',(req,res)=>{
    guard(req);const f=filters(req.query)
    res.json({genres,platforms:Object.keys(platforms),observedAt,onlineEnabled:Boolean(search)&&maxDailyCalls>0,results:filterCatalog(f)})
  })
  app.post('/api/research/discover',json,async (req,res)=>{
    guard(req);const f=filters(req.body)
    if(f.platform==='All platforms')throw new HttpError(400,'Choose one platform for online discovery.')
    if(!search||maxDailyCalls<=0)throw new HttpError(503,'Online discovery is not configured.')
    if(req.body?.confirmSearch!==true)throw new HttpError(400,'Confirm the provider search.')
    const today=new Date().toISOString().slice(0,10)
    if(day!==today){day=today;globalCount=0;perUser.clear()}
    const n=perUser.get(req.user.id)||0
    if(globalCount>=maxDailyCalls||n>=Math.min(5,maxDailyCalls))throw new HttpError(429,'Daily research search limit reached.')
    globalCount++;perUser.set(req.user.id,n+1)
    try {
      const results=await search(f)
      res.json({results: Array.isArray(results)?results.slice(0,12):[],query:f,remaining:Math.min(maxDailyCalls-globalCount,5-n-1)})
    } catch { throw new HttpError(502,'Search provider is unavailable. The catalog is still available.') }
  })
}
