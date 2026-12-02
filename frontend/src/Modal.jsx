import { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'

export function Modal({ title, close, busy, className = '', children }) {
  const dialog = useRef(null)
  const titleId = useId()

  useEffect(() => {
    const element = dialog.current
    element.showModal()
    element.querySelector('[data-initial-focus]')?.focus()
    return () => element.close()
  }, [])

  return (
    <dialog ref={dialog} className={`dialog ${className}`} aria-labelledby={titleId} onCancel={(event) => {
      event.preventDefault()
      if (!busy) close()
    }}>
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" type="button" aria-label="Close" disabled={busy} onClick={close}><X size={20} /></button>
      </div>
      {children}
    </dialog>
  )
}
