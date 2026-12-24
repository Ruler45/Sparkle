import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Download, ExternalLink, Filter, Search, Upload } from 'lucide-react'
import { Navigate,useOutletContext } from 'react-router-dom'
import { api } from './auth'
import { Feedback,useResource } from './Resource'
import { validateDossier,safeResearchUrl,episodeText,dossierKey,loadDossiers,saveDossiers } from './microdramaResearch.mjs'
import './research.css'

const label = {original_screenplay:'Original screenplay',authorized_transcript:'Transcript',reconstructed_screenplay:'Reconstructed screenplay',research_notes:'Research notes'}
const asText = v => typeof v==='string'?v:v==null?'':JSON.stringify(v)
function SourceLink({url,children}){
  const safe=safeResearchUrl(url)
  return safe?<a href={safe} target="_blank" rel="noreferrer noopener">{children||'Open source'} <ExternalLink size={12}/></a>:null
}
function download(d, name){
  const blob=new Blob([JSON.stringify(d,null,2)],{type:'application/json'})
  const url=URL.createObjectURL(blob),a=document.createElement('a')
  a.href=url;a.download=name.replace(/[^a-zA-Z0-9_-]+/g,'-')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
function Dossier({entry}){
  const [episode,setEpisode]=useState(entry.episodes[0]?.number||null)
  const selected=entry.episodes.find(e=>e.number===episode)
  const b=entry.series_bible,coverage=entry.coverage
  return <div className="research-dossier">
    <div className="research-title-row"><div><p className="research-eyebrow">{asText(entry.show.platform)||'Reference library'}</p><h2>{entry.show.title}</h2></div><button type="button" className="button button-outline compact" onClick={()=>download(entry,entry.show.title)}><Download size={14}/> Export JSON</button></div>
    <div className="research-metrics"><div><strong>{coverage.available.length}</strong><span>Available episodes</span></div><div><strong>{coverage.expected??'Unknown'}</strong><span>Expected</span></div><div><strong>{coverage.missing?.length??'Unknown'}</strong><span>Missing</span></div></div>
    {coverage.missing?.length>0&&<p className="research-note">Missing episodes: {coverage.missing.join(', ')}. No fabricated scripts.</p>}
    <section><h3>Series synopsis</h3><p>{asText(b?.synopsis)||'Series synopsis has not been synthesized.'}</p></section>
    <section><h3>Core characters</h3>{b?.core_characters?.length?<div className="research-character-grid">{b.core_characters.map((c,i)=><article key={i}><strong>{c.name}</strong><span>{asText(c.role)}</span><p>{asText(c.description)}</p>{c.arc&&<p><b>Arc:</b> {asText(c.arc)}</p>}{c.evidence_episodes&&<small>Source episodes: {asText(c.evidence_episodes)}</small>}</article>)}</div>:<p className="research-note">No character bible imported.</p>}</section>
    <section><h3>Episode scripts</h3><div className="research-episode-select">{entry.episodes.map(e=><button type="button" key={e.number} className={'research-chip'+(episode===e.number?' selected':'')} onClick={()=>setEpisode(e.number)}>EP {e.number}</button>)}</div>
      {selected?<><p className="research-note">{label[selected.kind]} · {asText(selected.source_ref)||'Unknown source'}</p>{(selected.data.analysis?.episode_synopsis||selected.data.episode_synopsis)&&<p>{asText(selected.data.analysis?.episode_synopsis||selected.data.episode_synopsis)}</p>}<pre className="research-script">{episodeText(selected)||'No screenplay text in this episode.'}</pre></>:<p className="research-note">No episodes imported.</p>}
    </section>
    {Array.isArray(entry.sources)&&entry.sources.length>0&&<section><h3>Research references</h3>{entry.sources.map((s,i)=><div key={i}><SourceLink url={s?.url}>{asText(s?.title)||'Source link'}</SourceLink></div>)}</section>}
    {entry.show.source_url&&<SourceLink url={entry.show.source_url}/>}
  </div>
}
export function MicrodramaResearch(){
  const {user,profile}=useOutletContext()
  if(!profile?.microdramaResearchEnabled)return <Navigate to="/app" replace/>
  return <ResearchWorkspace key={user.uid} user={user}/>
}
function ResearchWorkspace({user}){
  const {data,loading,error,reload}=useResource(user,'/research/catalog')
  const [tab,setTab]=useState('discover'),[genre,setGenre]=useState('All genres'),[platform,setPlatform]=useState('All platforms'),[q,setQ]=useState(''),[country,setCountry]=useState('ALL'),[results,setResults]=useState(null),[busy,setBusy]=useState(false),[problem,setProblem]=useState(''),[library,setLibrary]=useState([]),[storageReady,setStorageReady]=useState(false),[storageError,setStorageError]=useState(''),[current,setCurrent]=useState(null),[approval,setApproval]=useState(false)
  const [importing,setImporting]=useState(false)
  const token=useRef(0)
  useEffect(()=>{let active=true;loadDossiers(user.uid).then(v=>{if(active){setLibrary(v);setCurrent(v[0]?dossierKey(v[0]):null);setStorageReady(true)}}).catch(e=>{if(active)setStorageError(e?.message||'Could not open local research library.')});return()=>{active=false;token.current++}},[user.uid])
  const visible=useMemo(()=> (data?.results||[]).filter(s=>(platform==='All platforms'||s.platform===platform)&&(genre==='All genres'||s.genreTags.includes(genre))&&(!q.trim()||[s.title,...s.genreTags].join(' ').toLowerCase().includes(q.trim().toLowerCase()))),[q,platform,genre,data])
  const selected=library.find(d=>dossierKey(d)===current)
  function changeFilter(set,v){token.current++;set(v);setResults(null);setProblem('');setBusy(false);setApproval(false)}
  async function searchOnline(){
    const request=++token.current;setBusy(true);setProblem('');setResults(null);setApproval(false)
    try{const out=await api(user,'/research/discover',{method:'POST',body:{genre,platform,q,country,confirmSearch:true},timeout:25000});if(request===token.current)setResults(out.results||[])}
    catch(e){if(request===token.current)setProblem(e.message||'Search failed.')}
    finally{if(request===token.current)setBusy(false)}
  }
  async function importFile(event){
    const file=event.target.files?.[0];event.target.value=''
    if(!file)return
    if(!storageReady){setStorageError('Local storage is not ready.');return}
    if(file.size>10*1024*1024){setStorageError('Choose a dossier JSON smaller than 10 MB.');return}
    setImporting(true);setStorageError('')
    try{const d=validateDossier(JSON.parse(await file.text()))
      const key=dossierKey(d)
      if(library.some(x=>dossierKey(x)===key))throw Error('A dossier for this show is already saved. Export a backup and remove it before importing a reviewed revision.')
      const next=[d,...library];await saveDossiers(user.uid,next);setLibrary(next);setCurrent(key);setTab('library')
    }catch(e){setStorageError(e.message||'Import failed.')}finally{setImporting(false)}
  }
  async function removeSelected(){
    if(!selected||!window.confirm('Remove this locally saved dossier? Export a backup first if you need it.'))return
    const next=library.filter(d=>dossierKey(d)!==current)
    try{await saveDossiers(user.uid,next);setLibrary(next);setCurrent(next[0]?dossierKey(next[0]):null)}catch(e){setStorageError(e.message)}
  }
  return <div className="research-page">
    <header className="research-title-row"><div><p className="research-eyebrow">SPARKLE / INTELLIGENCE</p><h1>Microdrama research</h1><p>Discover stories by genre and build a private, source-backed screenplay library.</p></div><label className={'button button-outline research-upload'+(!storageReady||importing?' disabled':'')}><Upload size={16}/>{importing?'Importing…':'Import dossier'}<input type="file" accept=".json,application/json" disabled={!storageReady||importing} onChange={importFile}/></label></header>
    <div className="research-tabs" role="group" aria-label="Research view"><button type="button" className={tab==='discover'?'active':''} onClick={()=>setTab('discover')}><Search size={15}/> Discover</button><button type="button" className={tab==='library'?'active':''} onClick={()=>setTab('library')}><BookOpen size={15}/> My dossiers <span>{library.length}</span></button></div>
    {storageError&&<p role="alert" className="form-error">{storageError}</p>}
    {tab==='discover'?<>
      {!data?<Feedback resource={{loading,error,reload}} loading="Loading research catalog."/>:<>
      <div className="research-filter-panel"><div className="research-eyebrow"><Filter size={13}/> FILTER BY GENRE</div><div className="research-genre-grid">{data.genres.map(g=><button type="button" key={g} className={'research-chip'+(genre===g?' selected':'')} onClick={()=>changeFilter(setGenre,g)}>{g}</button>)}</div>
        <div className="research-filter-row"><label>Platform<select value={platform} onChange={e=>changeFilter(setPlatform,e.target.value)}><option>All platforms</option>{data.platforms.map(p=><option key={p}>{p}</option>)}</select></label><label>Market<select value={country} onChange={e=>changeFilter(setCountry,e.target.value)}>{['ALL','IN','US','GB','CA','AU'].map(c=><option value={c} key={c}>{c==='ALL'?'Global':c}</option>)}</select></label><label>Keywords<input value={q} maxLength={100} placeholder="e.g. reincarnation, betrayal, comedy" onChange={e=>changeFilter(setQ,e.target.value)}/></label></div>
        {data.onlineEnabled?<div className="research-search-action"><label><input type="checkbox" checked={approval} onChange={e=>setApproval(e.target.checked)}/> Allow one provider search (may use search API quota)</label><button type="button" className="button button-primary" disabled={busy||!approval||platform==='All platforms'} onClick={searchOnline}>{busy?'Searching…':'Search online'}</button>{platform==='All platforms'&&<small>Choose one platform to search online.</small>}</div>:<p className="research-note">Online search is not configured. The dated catalog can still be filtered; no paid calls are made.</p>}
      </div>
      {problem&&<p className="form-error" role="alert">{problem}</p>}
      <div className="research-title-row"><h2>{results!==null?'Online candidates':'Catalog snapshot'} <span className="research-note">({(results??visible).length})</span></h2><span className="research-note">{results!==null?'Unranked search results':'Observed '+data.observedAt.slice(0,10)+' · inferred tags'}</span></div>
      {busy&&<p role="status">Searching the selected platform…</p>}
      <div className="research-result-grid">{(results??visible).map(s=><article className="research-show-card" key={s.id}><div className="research-title-row"><span className="research-eyebrow">{s.platform}</span><span className="research-rank">{s.rank===null?'Candidate':'#'+s.rank}</span></div><h3>{s.title}</h3><div className="research-tags">{s.genreTags.map(t=><span key={t}>{t}</span>)}</div><p className="research-note">{s.evidenceType==='dated_chart'?'Observed chart order, not current live rank.':'Search match; genre and popularity unverified.'}</p><SourceLink url={s.sourceUrl}>{s.evidenceType==='dated_chart'?'View chart':'View listing'}</SourceLink></article>)}</div>
      {!busy&&!(results??visible).length&&<p className="research-note">No results. Try a different genre or platform, or configure online discovery.</p>}
      </>}
    </>:<div className="research-library"><aside><h2>Saved shows</h2><p className="research-note">Stored in this browser, scoped to your signed-in account. Not uploaded to Sparkle.</p>{library.map(d=><button type="button" key={dossierKey(d)} className={'research-library-item'+(current===dossierKey(d)?' selected':'')} onClick={()=>setCurrent(dossierKey(d))}>{d.show.title}<small>{d.coverage.available.length} episodes</small></button>)}{selected&&<button className="button button-outline compact" type="button" onClick={removeSelected}>Remove selected</button>}</aside>{selected?<Dossier key={current} entry={selected}/>:<div className="research-dossier"><h2>Your reading library</h2><p>Import a dossier.json exported by the Microdrama Scout agent. It can contain a show synopsis, core characters and scripts for all available episodes.</p><p className="research-note">Unavailable episodes remain missing. Only import sources you may process and retain.</p></div>}</div>}
  </div>
}
