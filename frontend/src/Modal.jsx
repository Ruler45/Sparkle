import { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'

export function Modal({ title, close, busy = false, className = '', children }) {
  const dialog = useRef(null)
  const backdropPress = useRef(false)
  const titleId = useId()

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    const previousFocus = document.activeElement
    if (!element.open) element.showModal()
    element.querySelector('[data-initial-focus]')?.focus()

    return () => {
      if (element.open) element.close()
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        previousFocus.focus()
      }
    }
  }, [])

  function requestClose() {
    if (!busy) close()
  }

  return (
    <dialog
      ref={dialog}
      className={`dialog ${className}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        requestClose()
      }}
      onPointerDown={(event) => {
        backdropPress.current = event.target === dialog.current
      }}
      onClick={(event) => {
        if (backdropPress.current && event.target === dialog.current) {
          requestClose()
        }
        backdropPress.current = false
      }}
    >
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" type="button" aria-label="Close" disabled={busy} onClick={requestClose}>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
