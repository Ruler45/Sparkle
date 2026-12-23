import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  cloudinarySignature,
  computeTargetBitrates,
  createCloudinaryVideoUploader,
  isCloudinaryVideoUrl,
  optimizedVideoUrl,
  videoPosterUrl,
} from '../src/cloudinary-video.js'
import { startVideoTakeWorker } from '../src/video-generation.js'

test('cloudinarySignature sorts parameters deterministically', () => {
  const sigA = cloudinarySignature({ timestamp: '100', public_id: 'a/b', overwrite: 'true' }, 'secret')
  const sigB = cloudinarySignature({ overwrite: 'true', timestamp: '100', public_id: 'a/b' }, 'secret')
  assert.equal(sigA, sigB)
  assert.equal(sigA.length, 40)
})

test('optimizedVideoUrl and videoPosterUrl transform only Cloudinary video URLs', () => {
  const raw = 'https://res.cloudinary.com/demo/video/upload/v123/sparkle/site/sparkle-ad.mp4'
  assert.equal(isCloudinaryVideoUrl(raw), true)
  assert.equal(
    optimizedVideoUrl(raw),
    'https://res.cloudinary.com/demo/video/upload/f_auto:video,q_auto/v123/sparkle/site/sparkle-ad.mp4',
  )
  // Idempotent when already transformed
  assert.equal(optimizedVideoUrl(optimizedVideoUrl(raw)), optimizedVideoUrl(raw))
  assert.equal(
    videoPosterUrl(raw),
    'https://res.cloudinary.com/demo/video/upload/so_0,f_auto,q_auto,w_960/v123/sparkle/site/sparkle-ad.jpg',
  )
  const local = '/videos/sparkle-ad.mp4'
  assert.equal(isCloudinaryVideoUrl(local), false)
  assert.equal(optimizedVideoUrl(local), local)
  assert.equal(videoPosterUrl(local), undefined)
})

test('computeTargetBitrates keeps >100 MB sources comfortably under 92 MB target', () => {
  const { totalKbps, videoKbps, audioKbps } = computeTargetBitrates({
    durationSeconds: 120,
    hasAudio: true,
    targetBytes: 92 * 1024 * 1024,
  })
  assert.equal(audioKbps, 128)
  assert.ok(videoKbps > 5000)
  const estimatedBytes = ((videoKbps + audioKbps) * 1000 * 120) / 8
  assert.ok(estimatedBytes < 95 * 1024 * 1024)
  assert.ok(totalKbps === videoKbps + audioKbps)
})

test('uploadFromUrl uses remote ingestion fast path and validates secure_url', async () => {
  const calls = []
  const uploader = createCloudinaryVideoUploader({
    cloudName: 'demo-cloud',
    cloudApiKey: 'key',
    cloudApiSecret: 'secret',
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, file: init.body.get('file') })
      return new Response(JSON.stringify({
        public_id: 'sparkle/p1/videos/t1',
        secure_url: 'https://res.cloudinary.com/demo-cloud/video/upload/v1/sparkle/p1/videos/t1.mp4',
        bytes: 123456,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    },
  })

  const res = await uploader.uploadFromUrl({
    sourceUrl: 'https://argolink.io/v1/videos/abc/file?sig=1',
    publicId: 'sparkle/p1/videos/t1',
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.cloudinary.com/v1_1/demo-cloud/video/upload')
  assert.equal(calls[0].file, 'https://argolink.io/v1/videos/abc/file?sig=1')
  assert.equal(res.provider, 'cloudinary')
  assert.equal(res.storageKey, 'sparkle/p1/videos/t1')
})

test('uploadFromUrl falls back to local fetch + upload when remote URL ingestion fails', async () => {
  let step = 0
  const uploader = createCloudinaryVideoUploader({
    cloudName: 'demo-cloud',
    cloudApiKey: 'key',
    cloudApiSecret: 'secret',
    chunkThresholdBytes: 1024 * 1024,
    triggerCompressBytes: 1024 * 1024,
    fetchImpl: async (url) => {
      step += 1
      if (step === 1) {
        return new Response(JSON.stringify({ error: { message: 'Failed to fetch remote URL' } }), { status: 400 })
      }
      if (url.startsWith('https://argolink.io/')) {
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), { status: 200 })
      }
      return new Response(JSON.stringify({
        public_id: 'sparkle/p1/videos/t2',
        secure_url: 'https://res.cloudinary.com/demo-cloud/video/upload/v1/sparkle/p1/videos/t2.mp4',
        bytes: 8,
      }), { status: 200 })
    },
  })

  const res = await uploader.uploadFromUrl({
    sourceUrl: 'https://argolink.io/v1/videos/xyz/file?sig=2',
    publicId: 'sparkle/p1/videos/t2',
  })
  assert.equal(step, 3)
  assert.equal(res.storageKey, 'sparkle/p1/videos/t2')
})

test('uploadFromFile uses chunked upload headers when file exceeds chunk threshold', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sparkle-chunk-test-'))
  try {
    const filePath = join(dir, 'big.mp4')
    await writeFile(filePath, Buffer.alloc(1200, 7))
    const ranges = []
    const uploadIds = new Set()
    const uploader = createCloudinaryVideoUploader({
      cloudName: 'demo-cloud',
      cloudApiKey: 'key',
      cloudApiSecret: 'secret',
      chunkSizeBytes: 500,
      chunkThresholdBytes: 400,
      triggerCompressBytes: 10 * 1024 * 1024,
      fetchImpl: async (_url, init) => {
        ranges.push(init.headers['Content-Range'])
        uploadIds.add(init.headers['X-Unique-Upload-Id'])
        return new Response(JSON.stringify({
          public_id: 'sparkle/p1/references/r1',
          secure_url: 'https://res.cloudinary.com/demo-cloud/video/upload/v1/sparkle/p1/references/r1.mp4',
          bytes: 1200,
        }), { status: 200 })
      },
    })
    const res = await uploader.uploadFromFile({ filePath, publicId: 'sparkle/p1/references/r1' })
    assert.deepEqual(ranges, ['bytes 0-499/1200', 'bytes 500-999/1200', 'bytes 1000-1199/1200'])
    assert.equal(uploadIds.size, 1)
    assert.equal(res.url, 'https://res.cloudinary.com/demo-cloud/video/upload/v1/sparkle/p1/references/r1.mp4')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('worker completes take and settles credits immediately while Cloudinary upload resolves in background', async () => {
  const events = []
  let releaseUpload
  const uploadPromise = new Promise((resolve) => { releaseUpload = resolve })
  const take = {
    id: 'take-1',
    projectId: 'proj-1',
    userId: 'user-1',
    model: 'happywan',
    status: 'running',
    requestId: 'req-1',
    generationJobId: 'job-1',
    settings: '{}',
  }
  const store = {
    failInterruptedVideoSubmissions: async () => {},
    pendingVideoTakes: async () => (events.includes('completed') ? [] : [take]),
    updateVideoTake: async (id, data) => {
      events.push(data.status)
      assert.equal(id, 'take-1')
      assert.equal(data.videoUrl, 'https://argolink.io/v1/videos/req-1/file?sig=1')
      assert.equal(data.queueStorage, true)
      return true
    },
    claimVideoStorage: async () => { events.push('claim'); return true },
    markVideoStored: async (_id, data) => {
      events.push(`stored:${data.videoUrl}`)
      return true
    },
    markVideoStorageRetry: async () => { events.push('retry'); return true },
    pendingVideoStorages: async () => [],
    pendingReferenceVideoStorages: async () => [],
  }
  const billing = {
    config: { refundFailedGenerations: true },
    walletService: {
      settleSuccess: async () => { events.push('settled') },
      settleFailure: async () => { events.push('failed-billing') },
    },
  }
  const provider = {
    pollIntervalMs: 60_000,
    poll: async () => ({ status: 'completed', videoUrl: 'https://argolink.io/v1/videos/req-1/file?sig=1', progress: 100 }),
  }
  const videoUploader = {
    uploadFromUrl: async () => {
      events.push('upload-start')
      await uploadPromise
      return {
        url: 'https://res.cloudinary.com/demo/video/upload/v1/sparkle/proj-1/videos/take-1.mp4',
        storageKey: 'sparkle/proj-1/videos/take-1',
      }
    },
  }

  const worker = startVideoTakeWorker(store, provider, billing, videoUploader)
  worker.wake()
  // Wait for immediate completion + settlement BEFORE upload finishes!
  for (let i = 0; i < 40 && !events.includes('upload-start'); i++) {
    await new Promise((r) => setTimeout(r, 15))
  }
  assert.ok(events.includes('completed'))
  assert.ok(events.includes('settled'))
  assert.equal(events.some((e) => e.startsWith('stored:')), false)

  releaseUpload()
  for (let i = 0; i < 40 && !events.some((e) => e.startsWith('stored:')); i++) {
    await new Promise((r) => setTimeout(r, 15))
  }
  worker.stop()
  assert.ok(events.includes('stored:https://res.cloudinary.com/demo/video/upload/v1/sparkle/proj-1/videos/take-1.mp4'))
  assert.equal(events.includes('failed-billing'), false)
})
