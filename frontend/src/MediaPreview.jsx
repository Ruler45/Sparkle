import { useState } from 'react'

export function MediaPreview({ src, ...props }) {
  return <PreviewSource key={src} src={src} {...props} />
}

function PreviewSource({ src, video, mediaRef, alt, thumbnail, onFailure, ...props }) {
  const [state, setState] = useState('loading')
  const [attempt, setAttempt] = useState(0)
  const label = alt || (video ? 'Video preview' : 'Image preview')
  if (!src) return <span className="preview-state">No preview</span>
  if (state === 'failed') {
    return <span className="preview-state" aria-label={label + ' unavailable'} title={label + ' unavailable'}>
      {thumbnail ? 'Unavailable' : <>
        Preview unavailable
        <button type="button" aria-label={'Retry preview of ' + label} onClick={() => {
          setAttempt(value => value + 1)
          setState('loading')
        }}>Retry preview</button>
      </>}
    </span>
  }

  function fail() {
    setState('failed')
    onFailure?.()
  }
  const ready = () => setState('ready')
  const common = { src, onError: fail, 'aria-busy': state === 'loading', ...props }
  return video
    ? <video key={attempt} ref={mediaRef} {...common} aria-label={label} onLoadedMetadata={ready} preload="metadata" playsInline />
    : <img key={attempt} {...common} alt={label} onLoad={ready} referrerPolicy="no-referrer" />
}
