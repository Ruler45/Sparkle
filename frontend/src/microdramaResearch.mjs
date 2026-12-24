const kinds = new Set(['original_screenplay','authorized_transcript','reconstructed_screenplay','research_notes'])
export function validateDossier(input) {
  if (!input || typeof input !== 'object' || typeof input.show?.title !== 'string' || !input.show.title.trim() || input.show.title.length>300 || !Array.isArray(input.episodes) || input.episodes.length>1000) throw Error('This is not a valid Microdrama Scout dossier.')
  const episodes=input.episodes
  const nums=new Set()
  for(const e of episodes){
    if(!Number.isInteger(e.number)||e.number<1||e.number>1000||nums.has(e.number)||!kinds.has(e.kind)||!e.data||typeof e.data!=='object')throw Error('Invalid or duplicate episode in this dossier.')
    nums.add(e.number)
    if(e.data.script_text!==undefined&&typeof e.data.script_text!=='string')throw Error('Invalid episode script.')
    if(e.data.scenes!==undefined&&(!Array.isArray(e.data.scenes)||e.data.scenes.some(s=>!s||typeof s!=='object'||!Array.isArray(s.dialogue)||s.dialogue.some(d=>!d||typeof d.text!=='string'))))throw Error('Invalid scene structure.')
  }
  const expected=input.coverage?.expected
  if(expected!==undefined&&expected!==null&&(!Number.isInteger(expected)||expected<1||expected>1000||episodes.some(e=>e.number>expected)))throw Error('Invalid expected episode count.')
  if(input.series_bible!==null&&input.series_bible!==undefined&&(typeof input.series_bible.synopsis!=='string'||!Array.isArray(input.series_bible.core_characters)||input.series_bible.core_characters.some(c=>!c||typeof c.name!=='string')))throw Error('Invalid series bible.')
  return {...input,episodes:[...episodes].sort((a,b)=>a.number-b.number),coverage:{available:[...nums].sort((a,b)=>a-b),expected:expected??null,missing:expected==null?null:Array.from({length:expected},(_,i)=>i+1).filter(n=>!nums.has(n))}}
}
export function storageScope(uid) {if(!uid)throw Error('A signed-in account is required.'); return 'sparkle-research:'+uid}
export function safeResearchUrl(url) {
  try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null}catch{return null}
}
export function episodeText(e){
  if(typeof e?.data?.script_text==='string')return e.data.script_text
  return (e?.data?.scenes||[]).map(s=>[
    (Number.isFinite(s.start_seconds)&&Number.isFinite(s.end_seconds)?s.start_seconds+'–'+s.end_seconds+'s ':'')+String(s.heading||'Scene'),
    String(s.action||''),...s.dialogue.map(d=>String(d.speaker||'Unknown')+': '+d.text),
    s.on_screen_text?'ON SCREEN: '+String(s.on_screen_text):'',s.uncertainties?'REVIEW: '+String(s.uncertainties):''
  ].filter(Boolean).join('\n')).join('\n\n')
}
export function dossierKey(d){return String(d.show.platform||'Unknown')+':'+d.show.title.trim().toLowerCase()}
export async function openResearchStore() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('sparkle-private-research',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('dossiers')
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error||Error('Local storage unavailable.'))
  })
}
export async function loadDossiers(uid){
  const db=await openResearchStore()
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('dossiers','readonly'),req=tx.objectStore('dossiers').get(storageScope(uid))
    req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error)
  })}finally{db.close()}
}
export async function saveDossiers(uid,value){
  const db=await openResearchStore()
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('dossiers','readwrite')
    tx.objectStore('dossiers').put(value,storageScope(uid));tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)
  })}finally{db.close()}
}
