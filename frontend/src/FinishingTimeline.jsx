import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, CheckCircle2, Download, Film, Layers, Plus, RefreshCw, Save, Scissors, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from './auth'

const formatSec = (ms) => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}s`

export function FinishingTimeline({
  user, project, scriptId, panels = [], takesFor, assets = [], aspectRatio = '16:9',
  canEdit, onSelectPanel, onRefreshStale,
}) {
  const editRoute = `/projects/${encodeURIComponent(project.id)}/production-agent/scripts/${encodeURIComponent(scriptId)}/episode-edit`
  const [loaded, setLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [fps, setFps] = useState(24)
  const [clips, setClips] = useState([])
  const [overlays, setOverlays] = useState([])
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [playheadMs, setPlayheadMs] = useState(0)
  const [selectedStaleIds, setSelectedStaleIds] = useState(() => new Set())
  const [newOverlay, setNewOverlay] = useState({ kind: 'title', text: '', startSec: 9, endSec: 10, oneFrame: false })

  const safeTakesFor = useCallback((panel) => {
    if (!panel || typeof takesFor !== 'function') return []
    const list = takesFor(panel)
    return Array.isArray(list) ? list : []
  }, [takesFor])

  const takeIndex = useMemo(() => {
    const map = new Map()
    for (const p of panels) {
      if (!p) continue
      for (const t of safeTakesFor(p)) map.set(t.id, { ...t, panelId: p.id, panelNumber: p.number })
    }
    return map
  }, [panels, safeTakesFor])

  const buildDefaultClips = useCallback(() => {
    const next = []
    for (const p of panels) {
      if (!p) continue
      const selected = safeTakesFor(p).filter((t) => t.status === 'completed' && t.isSelected && t.videoUrl)
      for (const accepted of selected.reverse()) {
        const durMs = Math.round((accepted.duration ?? p.duration ?? 5) * 1000)
        next.push({ takeId: accepted.id, panelId: p.id, trimStartMs: 0, trimEndMs: durMs, fullDurationMs: durMs })
      }
    }
    return next
  }, [panels, safeTakesFor])

  const takeIndexRef = useRef(takeIndex)
  takeIndexRef.current = takeIndex
  const buildDefaultClipsRef = useRef(buildDefaultClips)
  buildDefaultClipsRef.current = buildDefaultClips

  const loadEdit = useCallback(async () => {
    if (!scriptId) return
    setError('')
    try {
      const data = await api(user, editRoute)
      const edit = data?.edit
      setRevision(edit?.revision ?? 0)
      setFps(edit?.fps ?? 24)
      if (Array.isArray(edit?.clips) && edit.clips.length) {
        setClips(edit.clips.map((c) => {
          const take = takeIndexRef.current.get(c.takeId)
          const fullMs = Math.round((take?.duration ?? 5) * 1000)
          return {
            takeId: c.takeId,
            panelId: take?.panelId ?? c.panelId ?? null,
            trimStartMs: Number.isInteger(c.trimStartMs) ? c.trimStartMs : 0,
            trimEndMs: Number.isInteger(c.trimEndMs) ? c.trimEndMs : fullMs,
            fullDurationMs: fullMs,
          }
        }))
      } else {
        setClips(buildDefaultClipsRef.current())
      }
      setOverlays(Array.isArray(edit?.overlays) ? edit.overlays : [])
      setDirty(false)
      setLoaded(true)
    } catch (err) {
      setError(err.message || 'Could not load finishing timeline.')
      setLoaded(true)
    }
  }, [user, editRoute, scriptId])

  useEffect(() => {
    void loadEdit()
  }, [loadEdit])

  const totalDurationMs = useMemo(
    () => clips.reduce((sum, c) => sum + Math.max(0, (c.trimEndMs ?? 0) - (c.trimStartMs ?? 0)), 0),
    [clips],
  )
  const effectiveMaxMs = Math.max(totalDurationMs, project.targetDurationMs ?? 10_000, ...overlays.map((o) => o.endMs ?? 0), 1000)

  const activeOverlays = useMemo(
    () => overlays.filter((ov) => playheadMs >= (ov.startMs ?? 0) && playheadMs <= (ov.endMs ?? 0)),
    [overlays, playheadMs],
  )

  const panelStatuses = useMemo(() => panels.filter(Boolean).map((p) => {
    const takes = safeTakesFor(p)
    const accepted = takes.find((t) => t.status === 'completed' && t.isSelected && t.videoUrl)
    const hasStaleRef = (p.references || []).some((r) => !r.imageUrl)
    const status = accepted && !hasStaleRef ? 'accepted' : hasStaleRef || !accepted ? 'stale' : 'ready'
    return { panel: p, accepted, hasStaleRef, status }
  }), [panels, safeTakesFor])

  const stalePanels = panelStatuses.filter((item) => item.status !== 'accepted')

  function moveClip(index, dir) {
    const target = index + dir
    if (target < 0 || target >= clips.length) return
    setClips((curr) => {
      const next = [...curr]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
    setDirty(true)
  }

  function updateTrim(index, field, secValue) {
    const ms = Math.max(0, Math.round(Number(secValue) * 1000))
    if (!Number.isFinite(ms)) return
    setClips((curr) => curr.map((c, i) => {
      if (i !== index) return c
      const next = { ...c, [field]: Math.min(c.fullDurationMs || ms, ms) }
      return next
    }))
    setDirty(true)
  }

  function addOverlay(event) {
    event.preventDefault()
    const text = newOverlay.text.trim()
    if (!text) return
    const startMs = Math.max(0, Math.round(Number(newOverlay.startSec) * 1000))
    const endMs = newOverlay.oneFrame
      ? startMs + Math.round(1000 / fps)
      : Math.max(startMs + 200, Math.round(Number(newOverlay.endSec) * 1000))
    setOverlays((curr) => [...curr, {
      id: `ov-${Date.now()}`,
      kind: newOverlay.kind,
      text,
      startMs,
      endMs,
      oneFrame: newOverlay.oneFrame,
      position: 'center',
      fontColor: newOverlay.kind === 'warning' ? '#ff4d4f' : '#ffffff',
    }])
    setNewOverlay((n) => ({ ...n, text: '' }))
    setDirty(true)
  }

  function removeOverlay(id) {
    setOverlays((curr) => curr.filter((o) => o.id !== id))
    setDirty(true)
  }

  async function saveTimeline() {
    setSaving(true)
    setError('')
    try {
      const payload = {
        revision,
        fps,
        clips: clips.map((c) => ({ takeId: c.takeId, trimStartMs: c.trimStartMs, trimEndMs: c.trimEndMs })),
        overlays: overlays.map((o) => ({
          id: o.id,
          kind: o.kind,
          text: o.text,
          startMs: o.startMs,
          endMs: o.endMs,
          oneFrame: Boolean(o.oneFrame),
          position: o.position || 'center',
          fontColor: o.fontColor || (o.kind === 'warning' ? '#ff4d4f' : '#ffffff'),
        })),
      }
      const res = await api(user, editRoute, { method: 'PUT', body: payload })
      setRevision(res.edit.revision)
      setDirty(false)
      toast.success(`Finishing timeline saved (rev ${res.edit.revision}). Accepted takes preserved.`)
    } catch (err) {
      setError(err.status === 409
        ? 'Revision conflict: another edit was saved. Click Reload to sync before saving.'
        : (err.message || 'Could not save finishing timeline.'))
    } finally {
      setSaving(false)
    }
  }

  async function exportFinishedCut() {
    if (dirty || exporting || !clips.length) return
    setExporting(true)
    setError('')
    try {
      const blob = await api(user, `${editRoute}/export`, {
        method: 'POST',
        body: { revision },
        responseType: 'blob',
      })
      const safeName = (project.name || 'episode-cut').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'episode-cut'
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${safeName}-rev${revision}-cut.mp4`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      toast.success(`Finished cut exported (rev ${revision}). Accepted takes preserved.`)
    } catch (err) {
      setError(err.status === 409
        ? (err.message || 'Episode edit or accepted takes changed. Click Reload to sync before exporting.')
        : (err.message || 'Could not export finished cut.'))
    } finally {
      setExporting(false)
    }
  }

  function selectAllStale() {
    setSelectedStaleIds(new Set(stalePanels.map((item) => item.panel.id)))
  }

  function toggleStaleId(id) {
    setSelectedStaleIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function triggerStaleRefresh() {
    const chosen = panels.filter((p) => selectedStaleIds.has(p.id))
    if (!chosen.length) return
    onRefreshStale?.(chosen)
  }

  return (
    <section className="po-card" aria-label="Visual shot board and finishing timeline" style={{ marginTop: 12, padding: 12 }}>
      <header className="po-card-head" style={{ marginBottom: 10 }}>
        <h2><Scissors size={15} aria-hidden="true" /> Finishing Timeline &amp; Shot Board</h2>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="production-meta-pill">Rev {revision}</span>
          <span className="production-meta-pill">{fps} fps</span>
          <span className="production-meta-pill">{formatSec(totalDurationMs)} cut</span>
          <button type="button" className="vw-pill-btn" onClick={() => void loadEdit()} disabled={saving || exporting}>
            <RefreshCw size={12} /> Reload
          </button>
          {canEdit && (
            <button type="button" className="button button-primary compact" onClick={() => void saveTimeline()} disabled={saving || exporting || !dirty}>
              <Save size={13} /> {saving ? 'Saving…' : dirty ? 'Save timeline' : 'Saved'}
            </button>
          )}
          <button
            type="button"
            className="vw-pill-btn is-accent-tint"
            onClick={() => void exportFinishedCut()}
            disabled={saving || exporting || dirty || clips.length === 0}
            title={dirty ? 'Save timeline changes before exporting' : clips.length === 0 ? 'Select accepted completed takes to export a finished cut' : `Export the saved cut (rev ${revision}) with trims, order, and timed overlays`}
          >
            <Download size={12} /> {exporting ? 'Exporting…' : 'Export finished cut'}
          </button>
        </div>
      </header>

      {error && <p className="form-error" role="alert">{error}</p>}

      {/* Named Elements / Reference State Bar (LTX Elements-inspired) */}
      {assets.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
            <Layers size={12} style={{ verticalAlign: 'middle' }} /> Stored Elements &amp; References ({assets.filter((a) => a.imageUrl).length}/{assets.length} ready)
          </div>
          <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
            {assets.map((asset) => (
              <div key={asset.id} style={{ minWidth: 118, border: '1px solid var(--border, #2b2f38)', borderRadius: 8, padding: 6, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {asset.imageUrl
                  ? <img src={asset.imageUrl} alt={asset.name} style={{ width: 32, height: 32, borderRadius: 4, objectFit: 'cover' }} />
                  : <span style={{ width: 32, height: 32, borderRadius: 4, background: 'rgba(255,255,255,0.06)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 10 }}>—</span>}
                <div style={{ minWidth: 0 }}>
                  <strong style={{ display: 'block', fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{asset.name}</strong>
                  <span className="p2-muted" style={{ fontSize: 10 }}>{asset.type} · {asset.imageUrl ? 'ready' : 'missing'}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Editable Visual Shot/Beat Board with Accepted Take Protection & Stale-Only Refresh */}
      <div style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
          <strong style={{ fontSize: 13 }}>Visual Shot Board ({panels.length} panel(s))</strong>
          {canEdit && stalePanels.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="vw-pill-btn" onClick={selectAllStale}>
                Select stale only ({stalePanels.length})
              </button>
              <button type="button" className="vw-pill-btn is-accent-tint" disabled={selectedStaleIds.size === 0} onClick={triggerStaleRefresh}>
                <RefreshCw size={12} /> Refresh selected ({selectedStaleIds.size})
              </button>
            </div>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 8 }}>
          {panelStatuses.map(({ panel, accepted, hasStaleRef, status }) => {
            const checked = selectedStaleIds.has(panel.id)
            return (
              <article key={panel.id} className="p2-mode-card" style={{ padding: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600 }}>
                    {canEdit && status !== 'accepted' && (
                      <input type="checkbox" checked={checked} onChange={() => toggleStaleId(panel.id)} aria-label={`Select panel ${panel.number} for stale refresh`} />
                    )}
                    Panel {panel.number}
                  </label>
                  <span className={`billing-status is-${status === 'accepted' ? 'completed' : 'warn'}`} style={{ fontSize: 10 }}>
                    {status === 'accepted' ? <><ShieldCheck size={10} /> Protected</> : hasStaleRef ? 'Missing ref' : 'Needs take'}
                  </span>
                </div>
                <p className="p2-muted" style={{ fontSize: 11, margin: '4px 0' }}>
                  {panel.duration}s · {(panel.references || []).length} ref(s) · {accepted ? `Accepted take (${accepted.duration ?? panel.duration}s)` : 'No accepted take'}
                </p>
                <button type="button" className="vw-pill-btn" onClick={() => onSelectPanel?.(panel)}>
                  Edit panel
                </button>
              </article>
            )
          })}
        </div>
      </div>

      {/* Trim & Reorder Clips List */}
      {clips.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}><Film size={13} style={{ verticalAlign: 'middle' }} /> Accepted Clip Order &amp; Trim</strong>
          <ul className="p2-list">
            {clips.map((clip, idx) => {
              const info = takeIndex.get(clip.takeId)
              return (
                <li key={`${clip.takeId}-${idx}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <strong>#{idx + 1} Panel {info?.panelNumber ?? '?'}</strong>
                    <span className="p2-muted" style={{ fontSize: 11, marginLeft: 6 }}>
                      {formatSec(clip.trimEndMs - clip.trimStartMs)} kept (of {formatSec(clip.fullDurationMs)})
                    </span>
                  </div>
                  {canEdit && (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <label style={{ fontSize: 11 }}>In (s)
                        <input type="number" step="0.1" min={0} max={(clip.fullDurationMs / 1000).toFixed(1)} value={(clip.trimStartMs / 1000).toFixed(1)} onChange={(e) => updateTrim(idx, 'trimStartMs', e.target.value)} style={{ width: 64, marginLeft: 4 }} aria-label={`Clip ${idx + 1} trim in seconds`} />
                      </label>
                      <label style={{ fontSize: 11 }}>Out (s)
                        <input type="number" step="0.1" min={0.1} max={(clip.fullDurationMs / 1000).toFixed(1)} value={(clip.trimEndMs / 1000).toFixed(1)} onChange={(e) => updateTrim(idx, 'trimEndMs', e.target.value)} style={{ width: 64, marginLeft: 4 }} aria-label={`Clip ${idx + 1} trim out seconds`} />
                      </label>
                      <button type="button" className="vw-pill-btn" disabled={idx === 0} onClick={() => moveClip(idx, -1)} aria-label={`Move clip ${idx + 1} earlier`}><ArrowUp size={12} /></button>
                      <button type="button" className="vw-pill-btn" disabled={idx === clips.length - 1} onClick={() => moveClip(idx, 1)} aria-label={`Move clip ${idx + 1} later`}><ArrowDown size={12} /></button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {/* Interactive Timed Title & Overlay Preview Stage */}
      <div style={{ borderTop: '1px solid var(--border, #2b2f38)', paddingTop: 10 }}>
        <strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Timed Overlay Preview Stage</strong>
        <div
          style={{
            position: 'relative',
            aspectRatio: aspectRatio.replace(':', ' / '),
            maxWidth: aspectRatio === '9:16' ? 220 : 420,
            background: '#0d1016',
            borderRadius: 8,
            border: '1px solid var(--border, #2b2f38)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 8,
            overflow: 'hidden',
          }}
          aria-label="Timed overlay preview"
        >
          <span className="p2-muted" style={{ fontSize: 11, position: 'absolute', top: 6, left: 8 }}>{formatSec(playheadMs)} / {formatSec(effectiveMaxMs)}</span>
          {activeOverlays.length === 0 ? (
            <span className="p2-muted" style={{ fontSize: 12 }}>No overlay active at {formatSec(playheadMs)}</span>
          ) : (
            <div style={{ textAlign: 'center', padding: 12 }}>
              {activeOverlays.map((ov) => (
                <div key={ov.id} style={{ color: ov.fontColor || '#fff', fontWeight: 700, fontSize: ov.kind === 'title' ? 22 : 14, letterSpacing: ov.kind === 'title' ? '0.12em' : 0 }}>
                  {ov.text}
                </div>
              ))}
            </div>
          )}
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 10 }}>
          <span>Playhead</span>
          <input type="range" min={0} max={effectiveMaxMs} step={100} value={playheadMs} onChange={(e) => setPlayheadMs(Number(e.target.value))} style={{ flex: 1 }} aria-label="Overlay preview playhead" />
          <span>{formatSec(playheadMs)}</span>
        </label>

        {overlays.length > 0 && (
          <ul className="p2-list" style={{ marginBottom: 8 }}>
            {overlays.map((ov) => (
              <li key={ov.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span><strong>{ov.kind}:</strong> “{ov.text}” <span className="p2-muted">({formatSec(ov.startMs)}–{formatSec(ov.endMs)}{ov.oneFrame ? ' · 1-frame' : ''})</span></span>
                {canEdit && <button type="button" className="vw-pill-btn" onClick={() => removeOverlay(ov.id)} aria-label={`Remove overlay ${ov.text}`}><Trash2 size={12} /></button>}
              </li>
            ))}
          </ul>
        )}

        {canEdit && (
          <form onSubmit={addOverlay} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ fontSize: 11 }}>Type
              <select value={newOverlay.kind} onChange={(e) => setNewOverlay((n) => ({ ...n, kind: e.target.value }))}>
                <option value="title">Title</option>
                <option value="warning">Warning</option>
                <option value="label">Label</option>
                <option value="ui">UI text</option>
              </select>
            </label>
            <label style={{ fontSize: 11, flex: 1, minWidth: 140 }}>Text
              <input placeholder="e.g. MOONSEED" maxLength={120} value={newOverlay.text} onChange={(e) => setNewOverlay((n) => ({ ...n, text: e.target.value }))} />
            </label>
            <label style={{ fontSize: 11, width: 68 }}>Start (s)
              <input type="number" step="0.1" min={0} value={newOverlay.startSec} onChange={(e) => setNewOverlay((n) => ({ ...n, startSec: e.target.value }))} />
            </label>
            <label style={{ fontSize: 11, width: 68 }}>End (s)
              <input type="number" step="0.1" min={0.1} value={newOverlay.endSec} disabled={newOverlay.oneFrame} onChange={(e) => setNewOverlay((n) => ({ ...n, endSec: e.target.value }))} />
            </label>
            <label className="billing-checkbox" style={{ fontSize: 11 }}>
              <input type="checkbox" checked={newOverlay.oneFrame} onChange={(e) => setNewOverlay((n) => ({ ...n, oneFrame: e.target.checked }))} /> 1-frame
            </label>
            <button type="submit" className="vw-pill-btn is-accent-tint" disabled={!newOverlay.text.trim()}><Plus size={12} /> Add overlay</button>
          </form>
        )}
      </div>
      {loaded && clips.length === 0 && !error && (
        <p className="p2-muted" style={{ fontSize: 12, marginTop: 8 }}>
          <CheckCircle2 size={12} style={{ verticalAlign: 'middle' }} /> Generate and select takes above to populate trim/reorder clips. Timed title &amp; warning overlays can already be drafted and saved now.
        </p>
      )}
    </section>
  )
}
