import { randomUUID } from 'node:crypto'
import { getAssetImageViews } from '../asset-image-views.js'
import { canAccessProjectType, canEditProject, workspaceRoles } from '../project-access.js'

const fields = `id,name,description,prompt,asset_type AS "type",image_url AS "imageUrl",project_id AS "projectId",
  base_asset_id AS "baseAssetId",remarks,created_by AS "createdBy",created_at AS "createdAt",updated_at AS "updatedAt"`
const linkedFields = `a.id,a.name,a.description,a.prompt,a.asset_type AS "type",a.image_url AS "imageUrl",a.project_id AS "projectId",
  a.base_asset_id AS "baseAssetId",a.remarks,a.created_by AS "createdBy",a.created_at AS "createdAt",a.updated_at AS "updatedAt"`
const imageFields = `id,asset_id AS "assetId",view_key AS "viewKey",view_label AS "viewLabel",image_url AS "imageUrl",
  image_provider AS "imageProvider",image_storage_key AS "imageStorageKey",aspect_ratio AS "aspectRatio",
  is_selected AS "isSelected",created_at AS "createdAt"`
const key = ({ name, type }) => `${type}:${name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()}`

export function createPostgresAssetStore(pool) {
  const one = async (client, sql, args) => (await client.query(sql, args)).rows[0] ?? null
  async function tx(work) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally { client.release() }
  }
  function formatAsset(asset, images) {
    const required = getAssetImageViews(asset.type)
    return { ...asset, images, imageGenerationComplete: required.length > 0 && required.every(({ key: view }) => images.some(({ viewKey }) => viewKey === view)) }
  }
  async function hydrate(client, asset) {
    if (!asset) return asset
    const images = (await client.query(`SELECT ${imageFields} FROM project_asset_images WHERE asset_id=$1 ORDER BY created_at DESC,id DESC`, [asset.id])).rows
    return formatAsset(asset, images)
  }
  async function hydrateMany(client, assets) {
    if (!assets.length) return []
    const ids = assets.map(({ id }) => id)
    const rows = (await client.query(`SELECT ${imageFields} FROM project_asset_images WHERE asset_id = ANY($1::text[]) ORDER BY created_at DESC,id DESC`, [ids])).rows
    const byAsset = new Map()
    for (const row of rows) {
      const list = byAsset.get(row.assetId)
      if (list) list.push(row)
      else byAsset.set(row.assetId, [row])
    }
    return assets.map((asset) => formatAsset(asset, byAsset.get(asset.id) ?? []))
  }
  const get = (client, projectId, id) => one(client, `SELECT ${fields} FROM project_assets WHERE project_id=$1 AND id=$2`, [projectId, id])
  const list = async (client, projectId, variants = false) => (await client.query(`SELECT ${fields} FROM project_assets WHERE project_id=$1 AND
    base_asset_id IS ${variants ? 'NOT ' : ''}NULL ORDER BY created_at ${variants ? 'ASC, lower(name)' : 'DESC'}, id`, [projectId])).rows
  async function create(client, projectId, createdBy, { name, description, prompt, type }) {
    const now = new Date().toISOString()
    return one(client, `INSERT INTO project_assets (id,project_id,created_by,name,description,prompt,asset_type,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING ${fields}`, [randomUUID(), projectId, createdBy, name, description, prompt, type, now])
  }
  async function variant(client, projectId, createdBy, baseId, { name, description, prompt, remarks }) {
    const base = await one(client, `SELECT ${fields} FROM project_assets WHERE project_id=$1 AND id=$2 AND base_asset_id IS NULL`, [projectId, baseId])
    if (!base) return null
    const now = new Date().toISOString()
    return hydrate(client, await one(client, `INSERT INTO project_assets(id,project_id,base_asset_id,created_by,name,description,prompt,asset_type,remarks,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING ${fields}`,
    [randomUUID(), projectId, baseId, createdBy, name, description, prompt, base.type, remarks, now]))
  }
  async function saveForScript(client, projectId, userId, scriptId, draft) {
    const existing = (await list(client, projectId)).find((asset) => key(asset) === key(draft))
    const asset = existing ?? await create(client, projectId, userId, draft)
    await client.query('INSERT INTO project_script_assets(script_id,asset_id,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [scriptId, asset.id, new Date().toISOString()])
    return { asset, created: !existing }
  }
  async function imageInsert(client, projectId, assetId, view, image, expectedPrompt) {
    const asset = await one(client, `SELECT ${fields} FROM project_assets WHERE project_id=$1 AND id=$2 FOR UPDATE`, [projectId, assetId])
    if (!asset || (expectedPrompt !== undefined && asset.prompt !== expectedPrompt)) return null
    const selected = !await one(client, 'SELECT 1 FROM project_asset_images WHERE asset_id=$1 AND is_selected=1', [assetId])
    const now = new Date().toISOString()
    await client.query(`INSERT INTO project_asset_images(id,asset_id,view_key,view_label,image_url,image_provider,image_storage_key,aspect_ratio,is_selected,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [randomUUID(), assetId, view.key, view.label, image.imageUrl, image.imageProvider, image.imageStorageKey, image.aspectRatio ?? 'unknown', Number(selected), now])
    if (selected) await client.query(`UPDATE project_assets SET image_url=$3,image_provider=$4,image_storage_key=$5,updated_at=$6
      WHERE project_id=$1 AND id=$2 AND image_url IS NULL`, [projectId, assetId, image.imageUrl, image.imageProvider, image.imageStorageKey, now])
    await client.query('UPDATE project_assets SET updated_at=$3 WHERE project_id=$1 AND id=$2', [projectId, assetId, now])
    return hydrate(client, await get(client, projectId, assetId))
  }
  async function remove(projectId, ids, variants) {
    return tx(async (client) => {
      const filter = variants ? ' AND base_asset_id IS NOT NULL' : ''
      const found = await client.query(`SELECT id FROM project_assets WHERE project_id=$1 AND id=ANY($2::text[])${filter} FOR UPDATE`, [projectId, ids])
      if (found.rowCount !== ids.length) return false
      await client.query(`DELETE FROM project_assets WHERE project_id=$1 AND id=ANY($2::text[])${filter}`, [projectId, ids])
      return true
    })
  }
  return {
    listAssets: async (projectId) => hydrateMany(pool, await list(pool, projectId)),
    listAssetVariants: async (projectId) => hydrateMany(pool, await list(pool, projectId, true)),
    getAsset: async (projectId, id) => hydrate(pool, await get(pool, projectId, id)),
    listScriptAssets: async (projectId, scriptId) => {
      const assets = (await pool.query(`SELECT ${linkedFields} FROM project_script_assets sa JOIN project_assets a ON a.id=sa.asset_id
        WHERE a.project_id=$1 AND sa.script_id=$2 ORDER BY a.asset_type,lower(a.name),a.id`, [projectId, scriptId])).rows
      return hydrateMany(pool, assets)
    },
    createAsset: (projectId, userId, draft) => create(pool, projectId, userId, draft),
    createAssetVariant: (projectId, userId, baseId, draft) => variant(pool, projectId, userId, baseId, draft),
    updateAsset: (projectId, id, { name, description, prompt, type }) => one(pool, `UPDATE project_assets SET name=$3,description=$4,prompt=$5,asset_type=$6,updated_at=$7 WHERE project_id=$1 AND id=$2 RETURNING ${fields}`, [projectId,id,name,description,prompt,type,new Date().toISOString()]),
    updateAssetVariant: (projectId, id, { name, description, prompt, remarks }) => one(pool, `UPDATE project_assets SET name=$3,description=$4,prompt=$5,remarks=$6,updated_at=$7 WHERE project_id=$1 AND id=$2 AND base_asset_id IS NOT NULL RETURNING ${fields}`, [projectId,id,name,description,prompt,remarks,new Date().toISOString()]),
    updateAssetPrompt: (projectId, id, updatedAt, prompt) => one(pool, `UPDATE project_assets SET prompt=$4,updated_at=$5 WHERE project_id=$1 AND id=$2 AND updated_at=$3 RETURNING ${fields}`, [projectId,id,updatedAt,prompt,new Date().toISOString()]),
    deleteAssets: (projectId, ids) => remove(projectId, ids, false),
    deleteAssetVariants: (projectId, ids) => remove(projectId, ids, true),
    createAssetForScript: (projectId, userId, scriptId, draft) => tx(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 2))', [projectId])
      return saveForScript(client, projectId, userId, scriptId, draft)
    }),
    saveExtractedAssets: (projectId, userId, source, drafts) => tx(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 2))', [projectId])
      const user = await one(client, 'SELECT * FROM users WHERE id=$1', [userId])
      const project = await one(client, `SELECT id,owner_id AS "ownerId",type FROM projects WHERE id=$1 AND
        (owner_id=$2 OR EXISTS(SELECT 1 FROM project_members WHERE project_id=$1 AND user_id=$2))`, [projectId,userId])
      let activePlan = null
      if (user && !workspaceRoles.has(user.role)) {
        activePlan = await one(client, `SELECT plan_id AS "planId", plan_name_snapshot AS "planName", plan_price_paise_snapshot AS "pricePaise"
          FROM billing_payments
          WHERE user_id=$1 AND credits_allocated=true AND payment_status IN ('captured','partially_refunded')
          ORDER BY plan_price_paise_snapshot DESC, credits_allocated_at DESC NULLS LAST
          LIMIT 1`, [userId])
      }
      if (!user || !project || !canAccessProjectType(project.type, user, activePlan) || !canEditProject(project, user)) return { status:'access-changed' }
      const script = await one(client, 'SELECT name,content FROM project_scripts WHERE project_id=$1 AND id=$2 FOR UPDATE', [projectId,source.id])
      if (!script || script.name !== source.name || script.content !== source.content) return { status:'script-changed' }
      const known = new Map((await list(client, projectId)).map((asset) => [key(asset),asset]))
      let created = 0
      let updated = 0
      for (const draft of drafts) {
        const assetKey = key(draft)
        const existing = known.get(assetKey)
        if (existing) {
          const legacy = /\b(?:seated|sitting|sat|standing|reaching|holding|working|operating|reacting|secured|restrained|strapped|turning|walking|running|emerging|positioned|located)\b|\b(?:private jet|captain seat|cockpit|aircraft cabin|runway|security booth|doorway|seatbelt|harness)\b/i
          if (draft.type === 'character' && legacy.test(existing.description) && existing.description !== draft.description) {
            await client.query('UPDATE project_assets SET description=$3,updated_at=$4 WHERE project_id=$1 AND id=$2', [projectId,existing.id,draft.description,new Date().toISOString()])
            known.set(assetKey, { ...existing, description:draft.description })
            updated++
          }
          await client.query('INSERT INTO project_script_assets(script_id,asset_id,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [source.id,existing.id,new Date().toISOString()])
        } else {
          const asset = await create(client,projectId,userId,draft)
          await client.query('INSERT INTO project_script_assets(script_id,asset_id,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [source.id,asset.id,new Date().toISOString()])
          known.set(assetKey,asset)
          created++
        }
      }
      return { status:'saved', created, updated, skipped:drafts.length-created-updated }
    }),
    listProductionVariants: async (projectId, scriptId) => {
      const result = await pool.query(`SELECT ${linkedFields} FROM production_script_variants v JOIN project_assets a ON a.id=v.variant_id
        JOIN project_scripts s ON s.id=v.script_id WHERE s.project_id=$1 AND a.project_id=$1 AND s.id=$2
        ORDER BY v.created_at,v.variant_id`, [projectId,scriptId])
      return hydrateMany(pool, result.rows)
    },
    saveDerivativeAnalysis: (projectId, userId, scriptId, items) => tx(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 2))', [projectId])
      const linked = (await client.query(`SELECT a.id FROM project_script_assets sa JOIN project_assets a ON a.id=sa.asset_id
        WHERE a.project_id=$1 AND sa.script_id=$2 AND a.base_asset_id IS NULL`, [projectId,scriptId])).rows
      const linkedBases = new Set(linked.map(({ id }) => id))
      const current = await list(client, projectId, true)
      const normalize = (value) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
      const selected = []
      let created = 0
      await client.query('DELETE FROM production_script_variants WHERE script_id=$1', [scriptId])
      for (const item of items) {
        if (!linkedBases.has(item.baseId)) throw new Error('A base asset is no longer linked to this script.')
        let result = item.variantId ? current.find((entry) => entry.id === item.variantId && entry.baseAssetId === item.baseId)
          : current.find((entry) => entry.baseAssetId === item.baseId && normalize(entry.name) === normalize(item.name))
        if (item.variantId && !result) throw new Error('A selected variant is no longer available.')
        if (!result) {
          result = await variant(client,projectId,userId,item.baseId,{ name:item.name, description:item.description, prompt:'', remarks:item.remarks })
          current.push(result)
          created++
        }
        await client.query('INSERT INTO production_script_variants(script_id,variant_id,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [scriptId,result.id,new Date().toISOString()])
        selected.push(await hydrate(client,result))
      }
      return { created, variants:[...new Map(selected.map((item) => [item.id,item])).values()] }
    }),
    saveAssetImageView: (projectId, id, prompt, view, image) => tx((client) => imageInsert(client, projectId, id, view, image, prompt)),
    addUploadedAssetImage: (projectId, id, image) => tx((client) => imageInsert(client, projectId, id, { key:'upload', label:'Uploaded image' }, image)),
    selectAssetImage: (projectId, id, imageId) => tx(async (client) => {
      const asset = await one(client, 'SELECT id FROM project_assets WHERE project_id=$1 AND id=$2 FOR UPDATE', [projectId,id])
      const image = await one(client, 'SELECT image_url,image_provider,image_storage_key FROM project_asset_images WHERE asset_id=$1 AND id=$2', [id,imageId])
      if (!asset || !image) return null
      await client.query('UPDATE project_asset_images SET is_selected=0 WHERE asset_id=$1', [id])
      await client.query('UPDATE project_asset_images SET is_selected=1 WHERE asset_id=$1 AND id=$2', [id,imageId])
      await client.query('UPDATE project_assets SET image_url=$3,image_provider=$4,image_storage_key=$5,updated_at=$6 WHERE project_id=$1 AND id=$2',
        [projectId,id,image.image_url,image.image_provider,image.image_storage_key,new Date().toISOString()])
      return hydrate(client, await get(client, projectId,id))
    }),
  }
}
