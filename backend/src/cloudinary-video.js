import { execFile as execFileCallback } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'

const execFile = promisify(execFileCallback)

export const FREE_PLAN_MAX_BYTES = 100 * 1024 * 1024
export const COMPRESS_TRIGGER_BYTES = 95 * 1024 * 1024
export const TARGET_COMPRESSED_BYTES = 92 * 1024 * 1024
export const CHUNK_UPLOAD_THRESHOLD_BYTES = 20 * 1024 * 1024
export const CHUNK_SIZE_BYTES = 6 * 1024 * 1024

export class CloudinaryVideoError extends Error {
  constructor(message, { code = 'UPLOAD_FAILED', transient = false } = {}) {
    super(message)
    this.code = code
    this.transient = transient
  }
}

export function cloudinarySignature(parameters, secret) {
  const payload = Object.entries(parameters)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name}=${value}`)
    .join('&') + secret
  return createHash('sha1').update(payload).digest('hex')
}

export function isCloudinaryVideoUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'https:' && url.hostname === 'res.cloudinary.com' && url.pathname.includes('/video/upload/')
  } catch {
    return false
  }
}

export function validateCloudinaryVideoUrl(secureUrl) {
  const url = new URL(secureUrl)
  if (url.protocol !== 'https:' || url.hostname !== 'res.cloudinary.com' || !url.pathname.includes('/video/upload/')) {
    throw new CloudinaryVideoError('Cloudinary returned an invalid video delivery URL.', { code: 'INVALID_URL', transient: false })
  }
  return url.href
}

export function optimizedVideoUrl(rawUrl, { width } = {}) {
  if (!isCloudinaryVideoUrl(rawUrl)) return rawUrl
  const marker = '/video/upload/'
  const idx = rawUrl.indexOf(marker)
  if (idx < 0) return rawUrl
  const prefix = rawUrl.slice(0, idx + marker.length)
  const rest = rawUrl.slice(idx + marker.length)
  if (/^(?:f_auto|q_auto|so_|w_)/.test(rest)) return rawUrl
  const transform = width ? `f_auto:video,q_auto,w_${Math.round(width)},c_limit/` : 'f_auto:video,q_auto/'
  return `${prefix}${transform}${rest}`
}

export function videoPosterUrl(rawUrl, { width = 960 } = {}) {
  if (!isCloudinaryVideoUrl(rawUrl)) return undefined
  const marker = '/video/upload/'
  const idx = rawUrl.indexOf(marker)
  if (idx < 0) return undefined
  const prefix = rawUrl.slice(0, idx + marker.length)
  const rest = rawUrl.slice(idx + marker.length).replace(/\.(?:mp4|mov|webm|m4v)(\?.*)?$/i, '.jpg$1')
  return `${prefix}so_0,f_auto,q_auto,w_${Math.round(width)}/${rest}`
}

export function computeTargetBitrates({ durationSeconds, hasAudio, targetBytes = TARGET_COMPRESSED_BYTES }) {
  const safeDuration = Math.max(1, Number(durationSeconds) || 1)
  const totalKbps = Math.floor((targetBytes * 8) / 1000 / safeDuration * 0.94)
  const audioKbps = hasAudio ? (totalKbps > 600 ? 128 : 96) : 0
  const videoKbps = Math.max(0, totalKbps - audioKbps)
  return { totalKbps, videoKbps, audioKbps }
}

export async function probeVideoFile(filePath, ffmpegBin = ffmpegPath) {
  if (!ffmpegBin) throw new CloudinaryVideoError('FFmpeg is unavailable on the server.', { code: 'NO_FFMPEG', transient: false })
  let info = ''
  try {
    await execFile(ffmpegBin, ['-i', filePath], { timeout: 30_000 })
  } catch (error) {
    info = `${error.stderr ?? ''}\n${error.stdout ?? ''}`
  }
  const videoMatch = info.match(/Stream\s+#\d+:\d+[^:]*:\s*Video:.*?(\d{2,5})x(\d{2,5})\b/)
  const durationMatch = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  const hasAudio = /Stream\s+#\d+:\d+[^:]*:\s*Audio:/i.test(info)
  const width = videoMatch ? Number(videoMatch[1]) : null
  const height = videoMatch ? Number(videoMatch[2]) : null
  const durationSeconds = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : null
  const fileStat = await stat(filePath)
  return { filePath, bytes: fileStat.size, width, height, hasAudio, durationSeconds }
}

export async function compressVideoForFreePlan(
  inputPath,
  workDir,
  {
    triggerBytes = COMPRESS_TRIGGER_BYTES,
    targetBytes = TARGET_COMPRESSED_BYTES,
    ffmpegBin = ffmpegPath,
  } = {},
) {
  const probe = await probeVideoFile(inputPath, ffmpegBin)
  if (probe.bytes <= triggerBytes) {
    return { filePath: inputPath, bytes: probe.bytes, compressed: false, probe }
  }
  if (!probe.durationSeconds || probe.durationSeconds <= 0) {
    throw new CloudinaryVideoError('Could not determine video duration for compression.', { code: 'PROBE_FAILED', transient: false })
  }
  const { videoKbps, audioKbps } = computeTargetBitrates({
    durationSeconds: probe.durationSeconds,
    hasAudio: probe.hasAudio,
    targetBytes,
  })
  if (videoKbps < 120) {
    throw new CloudinaryVideoError(
      'Video is too long to compress under the 100 MB Cloudinary Free plan limit without severe quality loss.',
      { code: 'TOO_LARGE_UNCOMPRESSIBLE', transient: false },
    )
  }

  async function encodePass(maxHeight, vKbps, aKbps, tag) {
    const outPath = join(workDir, `compressed-${tag}.mp4`)
    const vf = probe.height && probe.height > maxHeight ? ['-vf', `scale=-2:${maxHeight}`] : []
    const args = [
      '-y', '-i', inputPath,
      ...vf,
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-b:v', `${vKbps}k`,
      '-maxrate', `${Math.round(vKbps * 1.15)}k`,
      '-bufsize', `${Math.round(vKbps * 2)}k`,
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      ...(probe.hasAudio ? ['-c:a', 'aac', '-b:a', `${aKbps}k`, '-ac', '2'] : ['-an']),
      outPath,
    ]
    await execFile(ffmpegBin, args, { timeout: 600_000, maxBuffer: 10 * 1024 * 1024 })
    const outStat = await stat(outPath)
    return { filePath: outPath, bytes: outStat.size }
  }

  let result = await encodePass(1080, videoKbps, audioKbps, 'p1')
  if (result.bytes > triggerBytes) {
    const fallbackV = Math.max(120, Math.floor(videoKbps * 0.85))
    const fallbackA = probe.hasAudio ? Math.min(96, audioKbps) : 0
    result = await encodePass(720, fallbackV, fallbackA, 'p2')
  }
  if (result.bytes >= FREE_PLAN_MAX_BYTES) {
    throw new CloudinaryVideoError(
      'Compressed video still exceeds the 100 MB Cloudinary Free plan limit.',
      { code: 'TOO_LARGE_UNCOMPRESSIBLE', transient: false },
    )
  }
  return { filePath: result.filePath, bytes: result.bytes, compressed: true, probe }
}

function classifyCloudinaryFailure(status, message = '') {
  const lower = String(message || '').toLowerCase()
  if (lower.includes('file size too large') || lower.includes('maximum is') || status === 413) {
    return new CloudinaryVideoError(message || 'Video exceeds Cloudinary size limit.', { code: 'TOO_LARGE', transient: false })
  }
  if (status === 429 || status >= 500) {
    return new CloudinaryVideoError(message || `Cloudinary temporary error (HTTP ${status}).`, { code: 'CLOUDINARY_TRANSIENT', transient: true })
  }
  return new CloudinaryVideoError(message || `Cloudinary rejected the video (HTTP ${status}).`, { code: 'CLOUDINARY_REJECTED', transient: false })
}

function sanitizePublicId(raw) {
  return String(raw || `video-${randomUUID()}`)
    .replace(/[^a-zA-Z0-9/_-]+/g, '-')
    .replace(/\/+/g, '/')
    .replace(/^\/|\/$/g, '')
}

export function createCloudinaryVideoUploader({
  cloudName,
  cloudApiKey,
  cloudApiSecret,
  fetchImpl = fetch,
  ffmpegBin = ffmpegPath,
  chunkSizeBytes = CHUNK_SIZE_BYTES,
  chunkThresholdBytes = CHUNK_UPLOAD_THRESHOLD_BYTES,
  triggerCompressBytes = COMPRESS_TRIGGER_BYTES,
  targetCompressBytes = TARGET_COMPRESSED_BYTES,
} = {}) {
  const cloud = cloudName?.trim()
  const cloudKey = cloudApiKey?.trim()
  const cloudSecret = cloudApiSecret?.trim()
  if (!cloud || !cloudKey || !cloudSecret) return null

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/video/upload`

  function buildAuthFields(publicId) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const cleanId = sanitizePublicId(publicId)
    const params = { overwrite: 'true', public_id: cleanId, timestamp }
    const signature = cloudinarySignature(params, cloudSecret)
    return { cleanId, timestamp, signature }
  }

  async function parseUploadResponse(response) {
    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      const msg = payload?.error?.message || `Cloudinary returned HTTP ${response.status}.`
      throw classifyCloudinaryFailure(response.status, msg)
    }
    if (typeof payload?.public_id !== 'string' || typeof payload?.secure_url !== 'string') {
      throw new CloudinaryVideoError('Cloudinary returned an invalid video response.', { code: 'INVALID_RESPONSE', transient: true })
    }
    return {
      url: validateCloudinaryVideoUrl(payload.secure_url),
      provider: 'cloudinary',
      storageKey: payload.public_id,
      bytes: Number(payload.bytes) || null,
      duration: Number(payload.duration) || null,
      width: Number(payload.width) || null,
      height: Number(payload.height) || null,
    }
  }

  async function uploadRemoteUrl(sourceUrl, publicId) {
    const { cleanId, timestamp, signature } = buildAuthFields(publicId)
    const body = new FormData()
    body.append('file', sourceUrl)
    body.append('api_key', cloudKey)
    body.append('timestamp', timestamp)
    body.append('public_id', cleanId)
    body.append('overwrite', 'true')
    body.append('signature', signature)

    let response
    try {
      response = await fetchImpl(endpoint, { method: 'POST', body, signal: AbortSignal.timeout(180_000) })
    } catch {
      throw new CloudinaryVideoError('Could not reach Cloudinary for remote video upload.', { code: 'CLOUDINARY_NETWORK', transient: true })
    }
    return parseUploadResponse(response)
  }

  async function uploadLocalStandard(filePath, publicId, bytes) {
    const { cleanId, timestamp, signature } = buildAuthFields(publicId)
    const fileHandle = await open(filePath, 'r')
    let buffer
    try {
      buffer = await fileHandle.readFile()
    } finally {
      await fileHandle.close()
    }
    const body = new FormData()
    body.append('file', new Blob([buffer], { type: 'video/mp4' }), 'video.mp4')
    body.append('api_key', cloudKey)
    body.append('timestamp', timestamp)
    body.append('public_id', cleanId)
    body.append('overwrite', 'true')
    body.append('signature', signature)

    let response
    try {
      response = await fetchImpl(endpoint, { method: 'POST', body, signal: AbortSignal.timeout(240_000) })
    } catch {
      throw new CloudinaryVideoError('Could not upload the video to Cloudinary.', { code: 'CLOUDINARY_NETWORK', transient: true })
    }
    const saved = await parseUploadResponse(response)
    return { ...saved, bytes: saved.bytes ?? bytes }
  }

  async function uploadLocalChunked(filePath, publicId, totalBytes) {
    const { cleanId, timestamp, signature } = buildAuthFields(publicId)
    const uniqueUploadId = randomUUID()
    const fileHandle = await open(filePath, 'r')
    try {
      let offset = 0
      let finalSaved = null
      while (offset < totalBytes) {
        const end = Math.min(offset + chunkSizeBytes, totalBytes)
        const length = end - offset
        const chunkBuf = Buffer.allocUnsafe(length)
        const { bytesRead } = await fileHandle.read(chunkBuf, 0, length, offset)
        const slice = bytesRead === length ? chunkBuf : chunkBuf.subarray(0, bytesRead)

        const body = new FormData()
        body.append('file', new Blob([slice], { type: 'video/mp4' }), 'video.mp4')
        body.append('api_key', cloudKey)
        body.append('timestamp', timestamp)
        body.append('public_id', cleanId)
        body.append('overwrite', 'true')
        body.append('signature', signature)

        let response
        try {
          response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
              'X-Unique-Upload-Id': uniqueUploadId,
              'Content-Range': `bytes ${offset}-${offset + bytesRead - 1}/${totalBytes}`,
            },
            body,
            signal: AbortSignal.timeout(240_000),
          })
        } catch {
          throw new CloudinaryVideoError('Chunked upload to Cloudinary failed due to a network error.', { code: 'CLOUDINARY_NETWORK', transient: true })
        }

        if (end >= totalBytes) {
          finalSaved = await parseUploadResponse(response)
        } else if (!response.ok) {
          const payload = await response.json().catch(() => null)
          throw classifyCloudinaryFailure(response.status, payload?.error?.message)
        } else {
          await response.body?.cancel().catch(() => {})
        }
        offset += bytesRead
      }
      if (!finalSaved) {
        throw new CloudinaryVideoError('Chunked upload completed without a Cloudinary response.', { code: 'INVALID_RESPONSE', transient: true })
      }
      return { ...finalSaved, bytes: finalSaved.bytes ?? totalBytes }
    } finally {
      await fileHandle.close()
    }
  }

  async function uploadFromFile({ filePath, publicId }) {
    const fileInfo = await stat(filePath)
    if (!fileInfo.size) {
      throw new CloudinaryVideoError('Cannot upload an empty video file.', { code: 'EMPTY_FILE', transient: false })
    }
    const workDir = await mkdtemp(join(tmpdir(), 'sparkle-cl-vid-'))
    try {
      let targetPath = filePath
      let targetBytes = fileInfo.size
      let compressed = false
      if (targetBytes > triggerCompressBytes) {
        const res = await compressVideoForFreePlan(filePath, workDir, {
          triggerBytes: triggerCompressBytes,
          targetBytes: targetCompressBytes,
          ffmpegBin,
        })
        targetPath = res.filePath
        targetBytes = res.bytes
        compressed = res.compressed
      }
      const saved = targetBytes > chunkThresholdBytes
        ? await uploadLocalChunked(targetPath, publicId, targetBytes)
        : await uploadLocalStandard(targetPath, publicId, targetBytes)
      return { ...saved, compressed, bytes: saved.bytes ?? targetBytes }
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async function uploadFromUrl({ sourceUrl, publicId }) {
    let parsed
    try {
      parsed = new URL(sourceUrl)
    } catch {
      throw new CloudinaryVideoError('Invalid source video URL.', { code: 'INVALID_SOURCE_URL', transient: false })
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new CloudinaryVideoError('Unsupported source video URL protocol.', { code: 'INVALID_SOURCE_URL', transient: false })
    }

    // Fast path: let Cloudinary ingest the remote URL server-to-server (0 backend bandwidth).
    try {
      const saved = await uploadRemoteUrl(parsed.href, publicId)
      return { ...saved, compressed: false }
    } catch (remoteErr) {
      if (remoteErr instanceof CloudinaryVideoError && remoteErr.code === 'CLOUDINARY_TRANSIENT') {
        throw remoteErr
      }
      // Fall through to local download (+ FFmpeg compress if >95 MB) + chunked/standard upload.
    }

    const workDir = await mkdtemp(join(tmpdir(), 'sparkle-cl-fetch-'))
    try {
      let response
      try {
        response = await fetchImpl(parsed.href, { signal: AbortSignal.timeout(180_000) })
      } catch {
        throw new CloudinaryVideoError('Could not download the source video for Cloudinary storage.', { code: 'SOURCE_NETWORK', transient: true })
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {})
        if (response.status === 403 || response.status === 404 || response.status === 410) {
          throw new CloudinaryVideoError(`Source video URL expired or unavailable (HTTP ${response.status}).`, { code: 'SOURCE_EXPIRED', transient: true })
        }
        throw new CloudinaryVideoError(`Could not download source video (HTTP ${response.status}).`, {
          code: 'SOURCE_DOWNLOAD_FAILED',
          transient: response.status === 429 || response.status >= 500,
        })
      }

      const rawPath = join(workDir, 'source.mp4')
      const out = createWriteStream(rawPath)
      const nodeStream = typeof response.body.getReader === 'function' ? Readable.fromWeb(response.body) : response.body
      await pipeline(nodeStream, out)

      return await uploadFromFile({ filePath: rawPath, publicId })
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  return {
    uploadFromUrl,
    uploadFromFile,
    optimizedVideoUrl,
    videoPosterUrl,
  }
}
