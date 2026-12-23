import { useEffect, useRef, useState } from 'react'

export function isCloudinaryVideoUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'https:' && url.hostname === 'res.cloudinary.com' && url.pathname.includes('/video/upload/')
  } catch {
    return false
  }
}

export function optimizedVideoUrl(rawUrl) {
  if (!isCloudinaryVideoUrl(rawUrl)) return rawUrl
  const marker = '/video/upload/'
  const idx = rawUrl.indexOf(marker)
  if (idx < 0) return rawUrl
  const prefix = rawUrl.slice(0, idx + marker.length)
  const rest = rawUrl.slice(idx + marker.length)
  if (/^(?:f_auto|q_auto|so_|w_)/.test(rest)) return rawUrl
  return `${prefix}f_auto:video,q_auto/${rest}`
}

export function videoPosterUrl(rawUrl) {
  if (!isCloudinaryVideoUrl(rawUrl)) return undefined
  const marker = '/video/upload/'
  const idx = rawUrl.indexOf(marker)
  if (idx < 0) return undefined
  const prefix = rawUrl.slice(0, idx + marker.length)
  const rest = rawUrl.slice(idx + marker.length).replace(/\.(?:mp4|mov|webm|m4v)(\?.*)?$/i, '.jpg$1')
  return `${prefix}so_0,f_auto,q_auto,w_960/${rest}`
}

/**
 * Prevents resetting playback to 0:00 if a video's URL swaps in the background
 * (e.g. ArgoLink -> Cloudinary) while the user is actively watching it.
 */
export function useStableVideoSrc(videoUrl) {
  const videoRef = useRef(null)
  const [activeUrl, setActiveUrl] = useState(videoUrl)
  const pendingUrlRef = useRef(videoUrl)
  pendingUrlRef.current = videoUrl

  useEffect(() => {
    if (!videoUrl) {
      setActiveUrl(videoUrl)
      return
    }
    const el = videoRef.current
    const isPlaying = Boolean(el && !el.paused && !el.ended)
    if (!activeUrl || !isPlaying) {
      setActiveUrl(videoUrl)
    }
  }, [videoUrl, activeUrl])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return undefined
    const applyPending = () => {
      if (pendingUrlRef.current && pendingUrlRef.current !== activeUrl) {
        setActiveUrl(pendingUrlRef.current)
      }
    }
    el.addEventListener('pause', applyPending)
    el.addEventListener('ended', applyPending)
    return () => {
      el.removeEventListener('pause', applyPending)
      el.removeEventListener('ended', applyPending)
    }
  }, [activeUrl])

  return {
    videoRef,
    src: optimizedVideoUrl(activeUrl),
    poster: videoPosterUrl(videoUrl),
  }
}
