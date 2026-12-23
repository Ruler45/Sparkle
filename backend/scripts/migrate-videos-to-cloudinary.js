import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCloudinaryVideoUploader, isCloudinaryVideoUrl } from '../src/cloudinary-video.js'
import { openPostgresStore } from '../src/postgres/store.js'
import { createArgoLinkVideoProvider } from '../src/video-generation.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../..')
const siteManifestPath = resolve(repoRoot, 'frontend/src/site-videos.json')
const siteVideosDir = resolve(repoRoot, 'frontend/public/videos')
const dryRun = process.argv.includes('--dry-run')

function formatMB(bytes) {
  return bytes ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : 'n/a'
}

const uploader = createCloudinaryVideoUploader({
  cloudName: process.env.CLOUDINARY_CLOUD_NAME,
  cloudApiKey: process.env.CLOUDINARY_API_KEY,
  cloudApiSecret: process.env.CLOUDINARY_API_SECRET,
})
if (!uploader) {
  console.error('Missing CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, or CLOUDINARY_API_SECRET in environment.')
  process.exit(1)
}

const provider = createArgoLinkVideoProvider({ apiKey: process.env.ARGOLINK_API_KEY })
const store = await openPostgresStore()

const summary = {
  site: { ok: 0, skipped: 0, failed: [] },
  takes: { ok: 0, compressed: 0, skipped: 0, failed: [] },
  refs: { ok: 0, compressed: 0, skipped: 0, failed: [] },
}

try {
  // 1. Homepage videos
  const manifest = JSON.parse(await readFile(siteManifestPath, 'utf8'))
  const siteEntries = [
    { key: 'sparkleAd', name: 'sparkle-ad', current: manifest.sparkleAd },
    ...manifest.samples.map((s) => ({ key: s.id, name: s.id, current: s.src })),
  ]
  console.log(`\n[site] Found ${siteEntries.length} homepage videos (dryRun=${dryRun})`)
  let manifestChanged = false
  for (const entry of siteEntries) {
    if (isCloudinaryVideoUrl(entry.current)) {
      summary.site.skipped += 1
      console.log(`  skip ${entry.name} (already on Cloudinary)`)
      continue
    }
    const localPath = resolve(siteVideosDir, `${entry.name}.mp4`)
    if (!existsSync(localPath)) {
      summary.site.failed.push({ id: entry.name, error: `Missing local file ${localPath}` })
      console.log(`  fail ${entry.name}: missing local file`)
      continue
    }
    if (dryRun) {
      console.log(`  would upload ${entry.name} -> sparkle/site/${entry.name}`)
      continue
    }
    try {
      const saved = await uploader.uploadFromFile({
        filePath: localPath,
        publicId: `sparkle/site/${entry.name}`,
      })
      if (entry.key === 'sparkleAd') {
        manifest.sparkleAd = saved.url
      } else {
        const sample = manifest.samples.find((s) => s.id === entry.key)
        if (sample) sample.src = saved.url
      }
      manifestChanged = true
      summary.site.ok += 1
      console.log(`  ok   ${entry.name} (${formatMB(saved.bytes)}${saved.compressed ? ', compressed' : ''})`)
    } catch (error) {
      summary.site.failed.push({ id: entry.name, error: error.message })
      console.log(`  fail ${entry.name}: ${error.message}`)
    }
  }
  if (manifestChanged && !dryRun) {
    await writeFile(siteManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    console.log(`  updated ${siteManifestPath}`)
  }

  // 2. Existing generated takes
  const takes = await store.listTakesForCloudinaryMigration()
  console.log(`\n[takes] Found ${takes.length} completed takes not yet on Cloudinary`)
  for (const take of takes) {
    if (dryRun) {
      console.log(`  would migrate take ${take.id} (project=${take.projectId})`)
      continue
    }
    try {
      await store.claimVideoStorage(take.id)
      const publicId = `sparkle/${take.projectId}/videos/${take.id}`
      let sourceUrl = take.sourceVideoUrl || take.videoUrl
      let uploaded
      try {
        uploaded = await uploader.uploadFromUrl({ sourceUrl, publicId })
      } catch (err) {
        if (err?.code === 'SOURCE_EXPIRED' && take.requestId && provider?.poll) {
          const refreshed = await provider.poll(take.requestId).catch(() => null)
          if (refreshed?.status === 'completed' && refreshed.videoUrl && refreshed.videoUrl !== sourceUrl) {
            sourceUrl = refreshed.videoUrl
            uploaded = await uploader.uploadFromUrl({ sourceUrl, publicId })
          } else {
            throw err
          }
        } else {
          throw err
        }
      }
      await store.markVideoStored(take.id, {
        videoUrl: uploaded.url,
        videoStorageKey: uploaded.storageKey,
      })
      summary.takes.ok += 1
      if (uploaded.compressed) summary.takes.compressed += 1
      console.log(`  ok   take ${take.id} (${formatMB(uploaded.bytes)}${uploaded.compressed ? ', compressed' : ''})`)
    } catch (error) {
      summary.takes.failed.push({ id: take.id, error: error.message })
      await store.markVideoStorageRetry(take.id, {
        attempts: 1,
        nextRetryAt: null,
        error: error.message,
        status: 'failed',
      }).catch(() => {})
      console.log(`  fail take ${take.id}: ${error.message}`)
    }
  }

  // 3. Existing uploaded reference videos
  const refs = await store.listReferenceVideosForCloudinaryMigration()
  console.log(`\n[refs] Found ${refs.length} uploaded reference videos not yet on Cloudinary`)
  for (const ref of refs) {
    if (dryRun) {
      console.log(`  would migrate ref ${ref.id} (${ref.name})`)
      continue
    }
    try {
      const uploaded = await uploader.uploadFromUrl({
        sourceUrl: ref.sourceUrl || ref.url,
        publicId: `sparkle/${ref.projectId}/references/${ref.id}`,
      })
      await store.markReferenceVideoStored(ref.id, {
        url: uploaded.url,
        storageKey: uploaded.storageKey,
      })
      summary.refs.ok += 1
      if (uploaded.compressed) summary.refs.compressed += 1
      console.log(`  ok   ref ${ref.id} (${formatMB(uploaded.bytes)}${uploaded.compressed ? ', compressed' : ''})`)
    } catch (error) {
      summary.refs.failed.push({ id: ref.id, error: error.message })
      await store.markReferenceVideoStorageRetry(ref.id, {
        attempts: 1,
        nextRetryAt: null,
        error: error.message,
        status: 'failed',
      }).catch(() => {})
      console.log(`  fail ref ${ref.id}: ${error.message}`)
    }
  }

  console.log('\n[summary]')
  console.log(JSON.stringify(summary, null, 2))
} finally {
  await store.close()
}
