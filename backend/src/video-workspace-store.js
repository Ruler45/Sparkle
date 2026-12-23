import { randomUUID } from 'node:crypto'

export const videoWorkspaceSchema = `
  CREATE TABLE production_video_panels (
    id TEXT PRIMARY KEY,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    prompt TEXT NOT NULL,
    added_asset_ids TEXT NOT NULL,
    excluded_asset_ids TEXT NOT NULL,
    prompt_signature TEXT NOT NULL,
    revision INTEGER NOT NULL
  );
  CREATE INDEX production_video_panels_script ON production_video_panels(script_id, model);
  CREATE TABLE production_video_takes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    panel_id TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id),
    model TEXT NOT NULL,
    duration INTEGER NOT NULL,
    settings TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'submitting', 'running', 'completed', 'failed')),
    request_id TEXT,
    video_url TEXT,
    progress INTEGER,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX production_video_one_pending_take ON production_video_takes(panel_id)
    WHERE status IN ('queued', 'submitting', 'running');
  CREATE INDEX production_video_takes_script ON production_video_takes(script_id, model);
  CREATE INDEX production_video_takes_pending ON production_video_takes(status, updated_at);
`

const panelFields = `id, prompt, added_asset_ids AS "addedAssetIds", excluded_asset_ids AS "excludedAssetIds",
  removed_asset_ids AS "removedAssetIds", prompt_signature AS "promptSignature", render_model AS "renderModel",
  render_duration AS "renderDuration", render_resolution AS resolution, render_audio AS "generateAudio", revision`
const takeFields = `id, panel_id AS "panelId", script_id AS "scriptId", model, duration, status,
  video_url AS "videoUrl", progress, error, is_selected AS "isSelected", output_snapshot AS "outputSnapshot", created_at AS "createdAt",
  COALESCE(json_extract(settings, '$.resolution'), '720p') AS resolution,
  COALESCE(json_extract(settings, '$.aspectRatio'), '9:16') AS "aspectRatio",
  COALESCE(json_extract(settings, '$.generateAudio'), 1) AS "generateAudio"`

export const emptyVideoPanel = {
  prompt: '', addedAssetIds: [], excludedAssetIds: [], removedAssetIds: [], promptSignature: '', renderModel: null,
  renderDuration: null, resolution: '720p', generateAudio: true, revision: 0,
}

function readPanel(row) {
  return {
    ...row,
    addedAssetIds: JSON.parse(row.addedAssetIds),
    excludedAssetIds: JSON.parse(row.excludedAssetIds),
    removedAssetIds: JSON.parse(row.removedAssetIds ?? '[]'),
    generateAudio: !!row.generateAudio,
  }
}

function readTake(row) {
  if (!row) return null
  let outputSnapshot = null
  if (row.outputSnapshot) {
    try { outputSnapshot = typeof row.outputSnapshot === 'string' ? JSON.parse(row.outputSnapshot) : row.outputSnapshot } catch { outputSnapshot = null }
  }
  return { ...row, outputSnapshot, generateAudio: !!row.generateAudio, isSelected: !!row.isSelected }
}

export function createVideoWorkspaceStore(db) {
  const getPanel = db.prepare(`SELECT ${panelFields} FROM production_video_panels WHERE script_id = ? AND model = ? AND id = ?`)
  const listPanels = db.prepare(`SELECT ${panelFields} FROM production_video_panels WHERE script_id = ? AND model = ?`)
  const insertPanel = db.prepare(`INSERT INTO production_video_panels
    (id, script_id, model, prompt, added_asset_ids, excluded_asset_ids, removed_asset_ids, prompt_signature, render_model, render_duration, render_resolution, render_audio, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT (id) DO NOTHING`)
  const updatePanel = db.prepare(`UPDATE production_video_panels
    SET prompt = ?, added_asset_ids = ?, excluded_asset_ids = ?, removed_asset_ids = ?, prompt_signature = ?, render_model = ?,
      render_duration = ?, render_resolution = ?, render_audio = ?, revision = revision + 1
    WHERE script_id = ? AND model = ? AND id = ? AND revision = ?`)
  const listTakes = db.prepare(`SELECT ${takeFields} FROM production_video_takes WHERE project_id = ? AND script_id = ?
    ORDER BY created_at DESC, id`)
  const getTake = db.prepare(`SELECT ${takeFields} FROM production_video_takes WHERE project_id = ? AND id = ?`)
  const insertTake = db.prepare(`INSERT INTO production_video_takes
    (id, project_id, script_id, panel_id, created_by, model, duration, settings, output_snapshot, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?) ON CONFLICT DO NOTHING`)
  const pendingTakes = db.prepare(`SELECT id, model, status, request_id AS "requestId", settings, project_id AS "projectId", created_by AS "userId"
    FROM production_video_takes WHERE status = 'queued' OR (status = 'running' AND updated_at <= ?) ORDER BY updated_at`)
  const claimTake = db.prepare(`UPDATE production_video_takes SET status = 'submitting', updated_at = ?
    WHERE id = ? AND status = 'queued'`)
  const confirmSubmission = db.prepare(`UPDATE production_video_takes SET status = 'running', request_id = ?, updated_at = ?
    WHERE id = ? AND status = 'submitting'`)
  const updateTake = db.prepare(`UPDATE production_video_takes SET status = ?, video_url = ?, progress = ?, error = ?, updated_at = ?
    WHERE id = ? AND status IN ('submitting', 'running')`)
  const failInterrupted = db.prepare(`UPDATE production_video_takes SET status = 'failed', error = ?, updated_at = ?
    WHERE status = 'submitting' AND updated_at < ?`)
  const clearSelectedTake = db.prepare(`UPDATE production_video_takes SET is_selected = 0
    WHERE project_id = ? AND script_id = ? AND panel_id = ?`)
  const markSelectedTake = db.prepare(`UPDATE production_video_takes SET is_selected = 1, updated_at = ?
    WHERE project_id = ? AND script_id = ? AND panel_id = ? AND id = ? AND status = 'completed'`)

  return {
    listVideoPanels: (scriptId, modelId) => listPanels.all(scriptId, modelId).map(readPanel),
    getVideoPanel(scriptId, modelId, panelId) {
      const row = getPanel.get(scriptId, modelId, panelId)
      return row ? readPanel(row) : emptyVideoPanel
    },
    saveVideoPanel(scriptId, modelId, panelId, values, expectedRevision) {
      const fields = [
        values.prompt, JSON.stringify(values.addedAssetIds), JSON.stringify(values.excludedAssetIds),
        JSON.stringify(values.removedAssetIds ?? []), values.promptSignature, values.renderModel,
        values.renderDuration, values.resolution, Number(values.generateAudio),
      ]
      const result = expectedRevision
        ? updatePanel.run(...fields, scriptId, modelId, panelId, expectedRevision)
        : insertPanel.run(panelId, scriptId, modelId, ...fields)
      return result.changes ? readPanel(getPanel.get(scriptId, modelId, panelId)) : null
    },
    saveIndependentUpload: ({ id, projectId, type, name, description = '', url, createdAt }) =>
      db.prepare(`INSERT INTO independent_uploads (id,project_id,media_type,name,description,url,created_at) VALUES (?,?,?,?,?,?,?)`).run(id, projectId, type, name, description, url, createdAt),
    listIndependentUploads: (projectId) =>
      db.prepare(`SELECT id, media_type AS type, name, description, url, created_at AS "createdAt" FROM independent_uploads WHERE project_id=? ORDER BY created_at DESC`).all(projectId),
    updateIndependentUploadMeta(projectId, url, { name, description }) {
      return db.prepare(`UPDATE independent_uploads SET name=?, description=? WHERE project_id=? AND url=?
        RETURNING id, media_type AS type, name, description, url, created_at AS "createdAt"`).get(name, description, projectId, url) ?? null
    },
    listIndependentSources: (projectId) =>
      db.prepare(`SELECT settings, video_url AS "videoUrl", created_at AS "createdAt" FROM production_video_takes WHERE project_id=? AND script_id IS NULL ORDER BY created_at DESC`).all(projectId),
    listIndependentVideoTakes: (projectId) => db.prepare(`SELECT ${takeFields}, json_extract(settings, '$.prompt') AS prompt FROM production_video_takes WHERE project_id = ? AND script_id IS NULL ORDER BY created_at DESC, id`).all(projectId).map(readTake),
    listVideoTakes: (projectId, scriptId) => listTakes.all(projectId, scriptId).map(readTake),
    getVideoTake: (projectId, takeId) => readTake(getTake.get(projectId, takeId)),
    queueVideoTake({ projectId, scriptId, panelId, userId, modelId, duration, settings, outputSnapshot = null }) {
      const id = randomUUID()
      const now = new Date().toISOString()
      return insertTake.run(id, projectId, scriptId, panelId, userId, modelId, duration, JSON.stringify(settings), outputSnapshot ? JSON.stringify(outputSnapshot) : null, now, now).changes
        ? readTake(getTake.get(projectId, id)) : null
    },
    pendingVideoTakes: (before) => pendingTakes.all(before),
    claimVideoTake: (id) => Boolean(claimTake.run(new Date().toISOString(), id).changes),
    confirmVideoSubmission: (id, requestId) => confirmSubmission.run(requestId, new Date().toISOString(), id),
    updateVideoTake(id, { status, videoUrl = null, progress = null, error = null }) {
      updateTake.run(status, videoUrl, progress, error, new Date().toISOString(), id)
    },
    failInterruptedVideoSubmissions(before) {
      failInterrupted.run('The server stopped before it could confirm the submission. Check ArgoLink Generation Tasks before starting another take.', new Date().toISOString(), before)
    },
    selectVideoTake(projectId, scriptId, panelId, takeId) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const now = new Date().toISOString()
        const existing = getTake.get(projectId, takeId)
        if (!existing || existing.scriptId !== scriptId || existing.panelId !== panelId || existing.status !== 'completed') {
          db.exec('ROLLBACK')
          return null
        }
        clearSelectedTake.run(projectId, scriptId, panelId)
        markSelectedTake.run(now, projectId, scriptId, panelId, takeId)
        db.exec('COMMIT')
        return readTake(getTake.get(projectId, takeId))
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
  }
}
