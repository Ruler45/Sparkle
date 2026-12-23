import { lookup as dnsLookup } from 'node:dns/promises'
import { execFile as execFileCallback } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'

const execFile = promisify(execFileCallback)

export const MAX_MEDIA_DOWNLOAD_BYTES = 250 * 1024 * 1024

export class VideoStitchError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function isDisallowedIp(address) {
  const ip = String(address || '').trim().toLowerCase()
  const version = isIP(ip)
  if (version === 4) {
    const parts = ip.split('.').map(Number)
    const [a, b] = parts
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true
    if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true
    const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (v4Mapped) return isDisallowedIp(v4Mapped[1])
    // Node's WHATWG URL parser normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1
    const v4MappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (v4MappedHex) {
      const hi = Number.parseInt(v4MappedHex[1], 16)
      const lo = Number.parseInt(v4MappedHex[2], 16)
      return isDisallowedIp(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`)
    }
    return false
  }
  return false
}

export function validateMediaFetchUrl(rawUrl) {
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    throw new VideoStitchError(400, 'One of the selected takes does not have a valid video URL.')
  }
  if (url.protocol !== 'https:') {
    throw new VideoStitchError(400, 'Only HTTPS media URLs are allowed for export.')
  }
  if (url.username || url.password) {
    throw new VideoStitchError(400, 'Media URLs must not contain embedded credentials.')
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new VideoStitchError(400, 'Private or local media URLs are not allowed for export.')
  }
  if (isIP(hostname) && isDisallowedIp(hostname)) {
    throw new VideoStitchError(400, 'Private or local media URLs are not allowed for export.')
  }
  return url
}

export async function downloadMediaToFile(rawUrl, destPath, {
  fetchImpl = fetch,
  lookupImpl = dnsLookup,
  maxBytes = MAX_MEDIA_DOWNLOAD_BYTES,
  timeoutMs = 120_000,
  label = 'take',
} = {}) {
  const url = validateMediaFetchUrl(rawUrl)
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (fetchImpl === fetch && !isIP(hostname)) {
    let records
    try {
      records = await lookupImpl(hostname, { all: true, verbatim: true })
    } catch {
      throw new VideoStitchError(502, `Could not resolve media host for ${label}.`)
    }
    if (!Array.isArray(records) || !records.length || records.some((rec) => isDisallowedIp(rec.address))) {
      throw new VideoStitchError(400, 'Private or local media URLs are not allowed for export.')
    }
  }
  let response
  try {
    response = await fetchImpl(url.href, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new VideoStitchError(502, `Could not download ${label} for export.`)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new VideoStitchError(502, `Could not download ${label} for export (HTTP ${response.status}).`)
  }
  const contentLengthHeader = response.headers?.get?.('content-length')
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {})
      throw new VideoStitchError(413, `${label} exceeds the maximum allowed video download size.`)
    }
  }

  let totalBytes = 0
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const writer = createWriteStream(destPath)
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = Buffer.from(value)
        totalBytes += chunk.length
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          writer.destroy()
          await rm(destPath, { force: true }).catch(() => {})
          throw new VideoStitchError(413, `${label} exceeds the maximum allowed video download size.`)
        }
        if (!writer.write(chunk)) {
          await new Promise((resolve, reject) => {
            writer.once('drain', resolve)
            writer.once('error', reject)
          })
        }
      }
      await new Promise((resolve, reject) => {
        writer.end((err) => (err ? reject(err) : resolve()))
      })
    } catch (error) {
      writer.destroy()
      if (error instanceof VideoStitchError) throw error
      throw new VideoStitchError(502, `Could not save ${label} for export.`)
    }
  } else {
    const bytes = Buffer.from(await response.arrayBuffer())
    totalBytes = bytes.length
    if (totalBytes > maxBytes) {
      throw new VideoStitchError(413, `${label} exceeds the maximum allowed video download size.`)
    }
    await writeFile(destPath, bytes)
  }
  if (totalBytes <= 0) {
    await rm(destPath, { force: true }).catch(() => {})
    throw new VideoStitchError(502, `${label} returned an empty video file.`)
  }
  return { filePath: destPath, bytes: totalBytes }
}

async function probeClip(ffmpegBin, filePath) {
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
  const duration = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : 5
  return { filePath, width, height, hasAudio, duration: Math.max(0.1, duration) }
}

export async function stitchVideos(videoUrls, { fetchImpl = fetch, ffmpegBin = ffmpegPath } = {}) {
  if (!Array.isArray(videoUrls) || !videoUrls.length) {
    throw new VideoStitchError(400, 'Select at least one completed video take to stitch.')
  }
  if (!ffmpegBin) {
    throw new VideoStitchError(503, 'FFmpeg is not available on the server to stitch videos.')
  }

  const workDir = await mkdtemp(join(tmpdir(), 'sparkle-stitch-'))
  try {
    const inputPaths = await Promise.all(videoUrls.map(async (rawUrl, index) => {
      const filePath = join(workDir, `clip-${String(index).padStart(4, '0')}.mp4`)
      await downloadMediaToFile(rawUrl, filePath, { fetchImpl, label: `take ${index + 1}` })
      return filePath
    }))

    const clips = await Promise.all(inputPaths.map((filePath) => probeClip(ffmpegBin, filePath)))
    const first = clips[0]
    const sameResolution = first.width && first.height && clips.every((c) => c.width === first.width && c.height === first.height)
    const sameAudio = clips.every((c) => c.hasAudio === first.hasAudio)
    const outputPath = join(workDir, 'stitched.mp4')

    if (sameResolution && sameAudio) {
      const concatPath = join(workDir, 'concat.txt')
      const concatContent = inputPaths.map((filePath) => `file '${filePath.replace(/'/g, "'\\''")}'`).join('\n')
      await writeFile(concatPath, concatContent, 'utf8')
      try {
        await execFile(ffmpegBin, [
          '-y', '-f', 'concat', '-safe', '0', '-i', concatPath,
          '-c', 'copy', '-movflags', '+faststart', outputPath,
        ], { timeout: 120_000, maxBuffer: 10 * 1024 * 1024 })
        return await readFile(outputPath)
      } catch {
        // Fall through to normalized re-encode if stream parameters still differ.
      }
    }

    const maxW = Math.max(...clips.map((c) => c.width || 1280))
    const maxH = Math.max(...clips.map((c) => c.height || 720))
    const targetW = maxW % 2 === 0 ? maxW : maxW + 1
    const targetH = maxH % 2 === 0 ? maxH : maxH + 1
    const anyAudio = clips.some((c) => c.hasAudio)

    const inputs = []
    const filterParts = []
    const concatStreams = []

    clips.forEach((clip, index) => {
      inputs.push('-i', clip.filePath)
      filterParts.push(
        `[${index}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${index}]`,
      )
      if (anyAudio) {
        if (clip.hasAudio) {
          filterParts.push(`[${index}:a]aformat=sample_rates=48000:channel_layouts=stereo[a${index}]`)
        } else {
          filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${clip.duration.toFixed(3)}[a${index}]`)
        }
        concatStreams.push(`[v${index}][a${index}]`)
      } else {
        concatStreams.push(`[v${index}]`)
      }
    })

    const concatFilter = `${concatStreams.join('')}concat=n=${clips.length}:v=1:a=${anyAudio ? 1 : 0}[outv]${anyAudio ? '[outa]' : ''}`
    const filterComplex = `${filterParts.join(';')};${concatFilter}`

    try {
      await execFile(ffmpegBin, [
        '-y', ...inputs,
        '-filter_complex', filterComplex,
        '-map', '[outv]',
        ...(anyAudio ? ['-map', '[outa]', '-c:a', 'aac'] : []),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22',
        '-movflags', '+faststart', outputPath,
      ], { timeout: 240_000, maxBuffer: 10 * 1024 * 1024 })
    } catch {
      throw new VideoStitchError(502, 'Could not stitch the selected video takes together.')
    }

    return await readFile(outputPath)
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}
