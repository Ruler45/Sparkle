import { useId, useLayoutEffect, useRef, useState } from 'react'

const maxPromptLength = 12000
const imageTag = (number) => `@Image ${number}`

function mentionAt(input) {
  const { value, selectionStart: start, selectionEnd: end } = input
  if (start !== end) return null
  const match = /(?:^|[^\p{L}\p{M}\p{N}_@])@([\p{L}\p{M}\p{N} ._'’&-]{0,80})$/u.exec(value.slice(0, end))
  if (!match || /^image\s*\d+ /i.test(match[1])) return null
  return { start: end - match[1].length - 1, end, query: match[1].trim().toLowerCase() }
}

export function VideoPromptInput({ value, references, readOnly, onChange, onBlur }) {
  const listId = useId()
  const input = useRef(null)
  const mirror = useRef(null)
  const activeOption = useRef(null)
  const nextCaret = useRef(null)
  const [mention, setMention] = useState(null)
  const [selected, setSelected] = useState(0)
  const [hovered, setHovered] = useState(null)
  const matchOpen = !readOnly && mention !== null
  const enabledReferences = references.filter(({ included, imageNumber }) => included && imageNumber)
  const matchingReferences = matchOpen ? enabledReferences.filter(({ name, imageNumber }) =>
    `${name} ${imageTag(imageNumber)} image${imageNumber}`.toLowerCase().includes(mention.query),
  ) : []
  const remaining = mention ? maxPromptLength - value.length + mention.end - mention.start : 0
  const matches = matchingReferences.filter(({ imageNumber }) => imageTag(imageNumber).length <= remaining)
  const activeIndex = Math.min(selected, matches.length - 1)
  const emptyMessage = matchingReferences.length
    ? 'The prompt is at its character limit.'
    : enabledReferences.length ? 'No matching image references.' : 'Add or enable an image reference to tag it here.'

  useLayoutEffect(() => {
    if (nextCaret.current === null) return
    input.current.focus()
    input.current.setSelectionRange(nextCaret.current, nextCaret.current)
    nextCaret.current = null
  }, [value, mention])

  useLayoutEffect(() => {
    const field = input.current
    const layer = mirror.current
    function syncMirror() {
      const styles = window.getComputedStyle(field)
      const borders = parseFloat(styles.borderLeftWidth) + parseFloat(styles.borderRightWidth)
      layer.style.width = `${field.clientWidth + borders}px`
      layer.scrollTop = field.scrollTop
      layer.scrollLeft = field.scrollLeft
    }
    syncMirror()
    const observer = new ResizeObserver(syncMirror)
    observer.observe(field)
    return () => observer.disconnect()
  }, [value])

  function updateMention(element) {
    setMention(mentionAt(element))
    setSelected(0)
  }

  function insert(asset) {
    const { start, end } = mention
    const tag = imageTag(asset.imageNumber)
    const suffix = value.slice(end)
    const spacer = !suffix || /^[\p{L}\p{N}_@]/u.test(suffix) ? ' ' : ''
    const replacement = tag + (remaining > tag.length ? spacer : '')
    nextCaret.current = start + replacement.length
    setMention(null)
    onChange(value.slice(0, start) + replacement + suffix)
  }

  function handleKeyDown(event) {
    if (!matchOpen || event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      setMention(null)
      event.preventDefault()
      return
    }
    if (!matches.length || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setSelected((activeIndex + step + matches.length) % matches.length)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      insert(matches[activeIndex])
    }
  }

  useLayoutEffect(() => { activeOption.current?.scrollIntoView({ block: 'nearest' }) }, [selected])

  const parts = []
  let offset = 0
  for (const match of value.matchAll(/@Image\s*(\d+)\b|<Image\s*(\d+)\s*>/gi)) {
    parts.push(value.slice(offset, match.index))
    const number = Number(match[1] ?? match[2])
    const asset = enabledReferences.find((item) => item.imageNumber === number)
    parts.push(<span key={match.index} className="video-prompt-tag" data-image-number={asset ? number : undefined}>{match[0]}</span>)
    offset = match.index + match[0].length
  }
  parts.push(value.slice(offset))

  function updateHover(event) {
    const tags = mirror.current?.querySelectorAll('[data-image-number]') ?? []
    for (const tag of tags) {
      for (const rect of tag.getClientRects()) {
        if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) {
          const asset = enabledReferences.find((item) => item.imageNumber === Number(tag.dataset.imageNumber))
          const bounds = input.current.getBoundingClientRect()
          setHovered({ asset, left: Math.min(rect.left - bounds.left, Math.max(0, bounds.width - 190)), top: rect.top - bounds.top })
          return
        }
      }
    }
    setHovered(null)
  }

  return <div className="video-prompt-input">
    <div className="video-prompt-mirror" aria-hidden="true" ref={mirror}><div>{parts}{'\n'}</div></div>
    <textarea ref={input} aria-label="Video prompt" aria-autocomplete="list"
      aria-controls={matches.length ? listId : undefined}
      aria-activedescendant={matches.length ? `${listId}-${activeIndex}` : undefined}
      placeholder="Write the shot sequence, timing, camera direction, dialogue, and sound. Type @ to tag an asset."
      value={value} maxLength={maxPromptLength} readOnly={readOnly}
      onChange={(event) => {
        onChange(event.target.value)
        if (!event.nativeEvent.isComposing) updateMention(event.target)
      }}
      onCompositionEnd={(event) => updateMention(event.currentTarget)}
      onMouseMove={updateHover}
      onMouseLeave={() => setHovered(null)}
      onScroll={(event) => {
        mirror.current.scrollTop = event.currentTarget.scrollTop
        mirror.current.scrollLeft = event.currentTarget.scrollLeft
        setHovered(null)
      }}
      onSelect={(event) => {
        const { selectionStart, selectionEnd } = event.currentTarget
        setMention((current) => current?.end === selectionStart && selectionStart === selectionEnd ? current : null)
      }}
      onKeyDown={handleKeyDown}
      onBlur={() => { setMention(null); onBlur() }} />
    {hovered && <div className="video-prompt-image-tooltip" role="tooltip" style={{ left: hovered.left, top: hovered.top }}>
      <img src={hovered.asset.imageUrl} alt={hovered.asset.name} />
      <span>{hovered.asset.name}</span>
    </div>}
    {matchOpen && <div className="video-prompt-mentions">
      {matches.length ? <ul id={listId} role="listbox" aria-label="Panel image references">
        {matches.map((asset, index) => {
          const active = index === activeIndex
          return <li key={asset.id} id={`${listId}-${index}`} role="option" aria-selected={active} ref={active ? activeOption : null}
            onMouseDown={(event) => event.preventDefault()} onClick={() => insert(asset)}>
            <img src={asset.imageUrl} alt="" />
            <span>{asset.name}</span>
            <small>{imageTag(asset.imageNumber)}</small>
          </li>
        })}
      </ul> : <p role="status">{emptyMessage}</p>}
    </div>}
  </div>
}
