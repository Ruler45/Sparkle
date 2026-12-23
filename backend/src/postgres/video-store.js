import { randomUUID } from 'node:crypto'
const emptyVideoPanel = {
  prompt: '', addedAssetIds: [], excludedAssetIds: [], removedAssetIds: [], promptSignature: '', renderModel: null,
  renderDuration: null, resolution: '720p', generateAudio: true, revision: 0,
}

const panelFields = `id, prompt, added_asset_ids AS "addedAssetIds", excluded_asset_ids AS "excludedAssetIds",
  removed_asset_ids AS "removedAssetIds", prompt_signature AS "promptSignature", render_model AS "renderModel",
  render_duration AS "renderDuration", render_resolution AS resolution, render_audio AS "generateAudio", revision`
const takeFields = `id, panel_id AS "panelId", script_id AS "scriptId", model, duration, status,
  video_url AS "videoUrl", progress, error, (is_selected = 1) AS "isSelected", output_snapshot AS "outputSnapshot", created_at AS "createdAt",
  video_provider AS "videoProvider", video_storage_status AS "videoStorageStatus",
  generation_job_id AS "generationJobId", quoted_credits AS "quotedCredits", reserved_credits AS "reservedCredits",
  consumed_credits AS "consumedCredits", pricing_version AS "pricingVersion",
  credit_settlement_status AS "creditSettlementStatus", retry_count AS "retryCount",
  next_retry_at AS "nextRetryAt",
  COALESCE(settings::jsonb->>'resolution', '720p') AS resolution,
  COALESCE(settings::jsonb->>'aspectRatio', '9:16') AS "aspectRatio",
  COALESCE((settings::jsonb->>'generateAudio')::boolean, true) AS "generateAudio"`

function panel(row) {
  return row ? {
    ...row,
    addedAssetIds: JSON.parse(row.addedAssetIds),
    excludedAssetIds: JSON.parse(row.excludedAssetIds),
    removedAssetIds: JSON.parse(row.removedAssetIds ?? '[]'),
    generateAudio: !!row.generateAudio,
  } : emptyVideoPanel
}

export function createPostgresVideoStore(pool) {
  const rows = async (sql, values) => (await pool.query(sql, values)).rows
  const one = async (sql, values) => (await rows(sql, values))[0] ?? null
  return {
    listVideoPanels: async (scriptId, model) => (await rows(`SELECT ${panelFields} FROM production_video_panels WHERE script_id=$1 AND model=$2`, [scriptId, model])).map(panel),
    getVideoPanel: async (scriptId, model, id) => panel(await one(`SELECT ${panelFields} FROM production_video_panels WHERE script_id=$1 AND model=$2 AND id=$3`, [scriptId, model, id])),
    async saveVideoPanel(scriptId, model, id, value, revision) {
      const args = [id, scriptId, model, value.prompt, JSON.stringify(value.addedAssetIds), JSON.stringify(value.excludedAssetIds),
        JSON.stringify(value.removedAssetIds ?? []), value.promptSignature, value.renderModel, value.renderDuration, value.resolution, Number(value.generateAudio)]
      const sql = revision
        ? `UPDATE production_video_panels SET prompt=$4, added_asset_ids=$5, excluded_asset_ids=$6, removed_asset_ids=$7, prompt_signature=$8,
          render_model=$9, render_duration=$10, render_resolution=$11, render_audio=$12, revision=revision+1
          WHERE id=$1 AND script_id=$2 AND model=$3 AND revision=$13 RETURNING ${panelFields}`
        : `INSERT INTO production_video_panels (id, script_id, model, prompt, added_asset_ids, excluded_asset_ids, removed_asset_ids, prompt_signature,
          render_model, render_duration, render_resolution, render_audio, revision)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1) ON CONFLICT (id) DO NOTHING RETURNING ${panelFields}`
      const result = await one(sql, revision ? [...args, revision] : args)
      return result ? panel(result) : null
    },
    saveIndependentUpload: ({
      id, projectId, type, name, description = '', url, createdAt,
      storageProvider = null, storageKey = null, storageStatus = null, sourceUrl = null,
    }) =>
      pool.query(
        `INSERT INTO independent_uploads
          (id,project_id,media_type,name,description,url,created_at,storage_provider,storage_key,storage_status,source_url,stored_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          id, projectId, type, name, description, url, createdAt,
          storageProvider, storageKey, storageStatus, sourceUrl,
          storageStatus === 'stored' ? new Date().toISOString() : null,
        ],
      ),
    listIndependentUploads: (projectId) =>
      rows(`SELECT id, media_type AS type, name, description, url, created_at AS "createdAt",
        storage_provider AS "storageProvider", storage_status AS "storageStatus"
        FROM independent_uploads WHERE project_id=$1 ORDER BY created_at DESC`, [projectId]),
    async updateIndependentUploadMeta(projectId, url, { name, description }) {
      const updated = await one(`UPDATE independent_uploads SET name=$3, description=$4 WHERE project_id=$1 AND url=$2
        RETURNING id, media_type AS type, name, description, url, created_at AS "createdAt"`, [projectId, url, name, description])
      return updated
    },
    listIndependentSources: (projectId) =>
      rows(`SELECT settings, video_url AS "videoUrl", created_at AS "createdAt" FROM production_video_takes WHERE project_id=$1 AND script_id IS NULL ORDER BY created_at DESC`, [projectId]),
    listIndependentVideoTakes: (projectId) => rows(`SELECT ${takeFields}, settings::jsonb->>'prompt' AS prompt FROM production_video_takes WHERE project_id=$1 AND script_id IS NULL ORDER BY created_at DESC, id`, [projectId]),
    listVideoTakes: (projectId, scriptId) => rows(`SELECT ${takeFields} FROM production_video_takes WHERE project_id=$1 AND script_id=$2 ORDER BY created_at DESC, id`, [projectId, scriptId]),
    getVideoTake: (projectId, id) => one(`SELECT ${takeFields} FROM production_video_takes WHERE project_id=$1 AND id=$2`, [projectId, id]),
    queueVideoTake: ({
      projectId, scriptId, panelId, userId, modelId, duration, settings, outputSnapshot = null,
      generationJobId = null, quotedCredits = null, reservedCredits = null,
      pricingVersion = null, creditSettlementStatus = null, estimatedProviderCostUsd = null,
    }) => {
      const now = new Date().toISOString()
      return one(`INSERT INTO production_video_takes
        (id, project_id, script_id, panel_id, created_by, model, duration, settings, output_snapshot, status, created_at, updated_at,
         generation_job_id, quoted_credits, reserved_credits, consumed_credits, pricing_version, credit_settlement_status, estimated_provider_cost_usd)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'queued',$10,$10,$11,$12,$13,0,$14,$15,$16) ON CONFLICT DO NOTHING RETURNING ${takeFields}`,
      [
        randomUUID(), projectId, scriptId, panelId, userId, modelId, duration, JSON.stringify(settings),
        outputSnapshot ? JSON.stringify(outputSnapshot) : null, now,
        generationJobId, quotedCredits, reservedCredits, pricingVersion, creditSettlementStatus, estimatedProviderCostUsd,
      ])
    },
    pendingVideoTakes: (before) => rows(`SELECT id, model, status, request_id AS "requestId", settings, project_id AS "projectId",
      created_by AS "userId", generation_job_id AS "generationJobId", retry_count AS "retryCount",
      estimated_provider_cost_usd AS "estimatedProviderCostUsd"
      FROM production_video_takes
      WHERE (status='queued' AND (next_retry_at IS NULL OR next_retry_at <= now()))
         OR (status='running' AND updated_at <= $1)
      ORDER BY updated_at`, [before]),
    claimVideoTake: async (id) => (await pool.query(`UPDATE production_video_takes SET status='submitting', next_retry_at=NULL, updated_at=$2
      WHERE id=$1 AND status='queued'`, [id, new Date().toISOString()])).rowCount === 1,
    deferVideoTakeForRetry: async (id, { retryCount, nextRetryAt, error = null }) => (await pool.query(`UPDATE production_video_takes
      SET status='queued', retry_count=$2, next_retry_at=$3::timestamptz, error=$4, updated_at=$5
      WHERE id=$1 AND status IN ('queued','submitting')`, [id, retryCount, nextRetryAt, error, new Date().toISOString()])).rowCount === 1,
    confirmVideoSubmission: async (id, requestId) => (await pool.query(`UPDATE production_video_takes SET status='running', request_id=$2, updated_at=$3
      WHERE id=$1 AND status='submitting'`, [id, requestId, new Date().toISOString()])).rowCount === 1,
    updateVideoTake: async (id, { status, videoUrl = null, progress = null, error = null, queueStorage = false }) => {
      const now = new Date().toISOString()
      if (status === 'completed' && videoUrl && queueStorage) {
        return (await pool.query(`UPDATE production_video_takes
          SET status=$2, video_url=$3, progress=$4, error=$5, updated_at=$6,
              source_video_url=$3, video_provider='argolink', video_storage_status='pending',
              video_storage_attempts=0, video_storage_next_retry_at=NULL, video_storage_error=NULL
          WHERE id=$1 AND status IN ('submitting','running')`,
        [id, status, videoUrl, progress, error, now])).rowCount === 1
      }
      return (await pool.query(`UPDATE production_video_takes
        SET status=$2, video_url=$3, progress=$4, error=$5, updated_at=$6 WHERE id=$1 AND status IN ('submitting','running')`,
      [id, status, videoUrl, progress, error, now])).rowCount === 1
    },
    pendingVideoStorages: (limit = 3) => rows(`SELECT id, project_id AS "projectId", request_id AS "requestId",
      COALESCE(source_video_url, video_url) AS "sourceVideoUrl",
      video_storage_attempts AS attempts, video_storage_status AS "storageStatus"
      FROM production_video_takes
      WHERE status='completed'
        AND COALESCE(source_video_url, video_url) IS NOT NULL
        AND (
          (video_storage_status='pending' AND (video_storage_next_retry_at IS NULL OR video_storage_next_retry_at <= now()))
          OR (video_storage_status='uploading' AND updated_at::timestamptz < now() - interval '10 minutes')
        )
      ORDER BY created_at ASC
      LIMIT $1`, [limit]),
    claimVideoStorage: async (id) => (await pool.query(`UPDATE production_video_takes
      SET video_storage_status='uploading', updated_at=$2
      WHERE id=$1 AND status='completed' AND (
        video_storage_status='pending'
        OR (video_storage_status='uploading' AND updated_at::timestamptz < now() - interval '10 minutes')
        OR video_storage_status IS NULL
      )`, [id, new Date().toISOString()])).rowCount === 1,
    markVideoStored: async (id, { videoUrl, videoStorageKey }) => (await pool.query(`UPDATE production_video_takes
      SET video_url=$2, video_provider='cloudinary', video_storage_key=$3, video_storage_status='stored',
          video_storage_error=NULL, video_storage_next_retry_at=NULL, video_stored_at=now(), updated_at=$4
      WHERE id=$1`, [id, videoUrl, videoStorageKey, new Date().toISOString()])).rowCount === 1,
    markVideoStorageRetry: async (id, { attempts, nextRetryAt = null, error = null, sourceVideoUrl = undefined, status = 'pending' }) => (await pool.query(`UPDATE production_video_takes
      SET video_storage_status=$2, video_storage_attempts=$3, video_storage_next_retry_at=$4::timestamptz,
          video_storage_error=$5, source_video_url=COALESCE($6, source_video_url), updated_at=$7
      WHERE id=$1`, [id, status, attempts, nextRetryAt, error ? String(error).slice(0, 500) : null, sourceVideoUrl ?? null, new Date().toISOString()])).rowCount === 1,
    pendingReferenceVideoStorages: (limit = 3) => rows(`SELECT id, project_id AS "projectId",
      COALESCE(source_url, url) AS "sourceUrl",
      storage_attempts AS attempts, storage_status AS "storageStatus"
      FROM independent_uploads
      WHERE media_type='video'
        AND COALESCE(source_url, url) IS NOT NULL
        AND (
          (storage_status='pending' AND (storage_next_retry_at IS NULL OR storage_next_retry_at <= now()))
          OR (storage_status='uploading' AND stored_at IS NULL AND created_at::timestamptz < now() - interval '10 minutes')
        )
      ORDER BY created_at ASC
      LIMIT $1`, [limit]),
    claimReferenceVideoStorage: async (id) => (await pool.query(`UPDATE independent_uploads
      SET storage_status='uploading'
      WHERE id=$1 AND media_type='video' AND storage_status IN ('pending','uploading')`, [id])).rowCount === 1,
    markReferenceVideoStored: async (id, { url, storageKey }) => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const prev = (await client.query(`SELECT project_id AS "projectId", url AS "oldUrl", source_url AS "sourceUrl" FROM independent_uploads WHERE id=$1 FOR UPDATE`, [id])).rows[0]
        if (!prev) {
          await client.query('ROLLBACK')
          return false
        }
        await client.query(`UPDATE independent_uploads
          SET url=$2, storage_provider='cloudinary', storage_key=$3, storage_status='stored',
              storage_error=NULL, storage_next_retry_at=NULL, source_url=COALESCE(source_url, $4), stored_at=now()
          WHERE id=$1`, [id, url, storageKey, prev.oldUrl])
        const matches = new Set([prev.oldUrl, prev.sourceUrl].filter((u) => u && u !== url))
        if (matches.size) {
          const takes = (await client.query(`SELECT id, settings FROM production_video_takes WHERE project_id=$1 AND script_id IS NULL`, [prev.projectId])).rows
          for (const take of takes) {
            let parsed
            try { parsed = JSON.parse(take.settings) } catch { continue }
            if (!Array.isArray(parsed?.videoUrls)) continue
            let changed = false
            const nextUrls = parsed.videoUrls.map((u) => {
              if (matches.has(u)) { changed = true; return url }
              return u
            })
            if (changed) {
              parsed.videoUrls = nextUrls
              await client.query(`UPDATE production_video_takes SET settings=$2 WHERE id=$1`, [take.id, JSON.stringify(parsed)])
            }
          }
        }
        await client.query('COMMIT')
        return true
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },
    markReferenceVideoStorageRetry: async (id, { attempts, nextRetryAt = null, error = null, status = 'pending' }) => (await pool.query(`UPDATE independent_uploads
      SET storage_status=$2, storage_attempts=$3, storage_next_retry_at=$4::timestamptz, storage_error=$5
      WHERE id=$1`, [id, status, attempts, nextRetryAt, error ? String(error).slice(0, 500) : null])).rowCount === 1,
    listTakesForCloudinaryMigration: () => rows(`SELECT id, project_id AS "projectId", request_id AS "requestId",
      COALESCE(source_video_url, video_url) AS "sourceVideoUrl", video_url AS "videoUrl",
      video_storage_status AS "storageStatus"
      FROM production_video_takes
      WHERE status='completed' AND video_url IS NOT NULL
        AND video_url NOT LIKE 'https://res.cloudinary.com/%'
      ORDER BY created_at ASC`),
    listReferenceVideosForCloudinaryMigration: () => rows(`SELECT id, project_id AS "projectId", name,
      COALESCE(source_url, url) AS "sourceUrl", url, storage_status AS "storageStatus"
      FROM independent_uploads
      WHERE media_type='video' AND url IS NOT NULL
        AND url NOT LIKE 'https://res.cloudinary.com/%'
      ORDER BY created_at ASC`),
    failInterruptedVideoSubmissions: async (before) => {
      // Mark metered interrupted submissions as 'unknown' rather than blindly failing/refunding,
      // so reconciliation can verify provider outcome first.
      const interrupted = await rows(
        `SELECT id, generation_job_id AS "generationJobId" FROM production_video_takes WHERE status='submitting' AND updated_at < $1`,
        [before],
      )
      for (const take of interrupted) {
        if (take.generationJobId) {
          await pool.query(
            `UPDATE generation_jobs SET generation_status='unknown', public_status_message='Generation delayed',
              last_error='Server stopped before submission confirmation; awaiting reconciliation.', updated_at=now()
             WHERE id=$1 AND generation_status IN ('queued','submitting')`,
            [take.generationJobId],
          )
        }
      }
      return pool.query(`UPDATE production_video_takes SET status='failed', error=$1, updated_at=$2
        WHERE status='submitting' AND updated_at < $3 AND generation_job_id IS NULL`,
      ['Generation delayed — please contact support if this issue persists.', new Date().toISOString(), before])
    },
    async selectVideoTake(projectId, scriptId, panelId, takeId) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const existing = (await client.query(`SELECT ${takeFields} FROM production_video_takes WHERE project_id=$1 AND script_id=$2 AND panel_id=$3 AND id=$4 AND status='completed' FOR UPDATE`, [projectId, scriptId, panelId, takeId])).rows[0]
        if (!existing) {
          await client.query('ROLLBACK')
          return null
        }
        await client.query('UPDATE production_video_takes SET is_selected=0 WHERE project_id=$1 AND script_id=$2 AND panel_id=$3', [projectId, scriptId, panelId])
        const updated = (await client.query(`UPDATE production_video_takes SET is_selected=1, updated_at=$5 WHERE project_id=$1 AND script_id=$2 AND panel_id=$3 AND id=$4 RETURNING ${takeFields}`, [projectId, scriptId, panelId, takeId, new Date().toISOString()])).rows[0]
        await client.query('COMMIT')
        return updated
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },
  }
}
