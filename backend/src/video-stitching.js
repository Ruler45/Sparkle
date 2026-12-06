import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'

const execFile = promisify(execFileCallback)

export class VideoStitchError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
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
      let url
      try {
        url = new URL(rawUrl)
      } catch {
        throw new VideoStitchError(400, 'One of the selected takes does not have a valid video URL.')
      }
      if (!['https:', 'http:'].includes(url.protocol)) {
        throw new VideoStitchError(400, 'One of the selected takes uses an unsupported video URL protocol.')
      }
      let response
      try {
        response = await fetchImpl(url.href, { signal: AbortSignal.timeout(120_000) })
      } catch {
        throw new VideoStitchError(502, `Could not download take ${index + 1} for stitching.`)
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw new VideoStitchError(502, `Could not download take ${index + 1} for stitching (HTTP ${response.status}).`)
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (!bytes.length) {
        throw new VideoStitchError(502, `Take ${index + 1} returned an empty video file.`)
      }
      const filePath = join(workDir, `clip-${String(index).padStart(4, '0')}.mp4`)
      await writeFile(filePath, bytes)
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
