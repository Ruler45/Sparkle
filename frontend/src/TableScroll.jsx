import { useEffect, useRef, useState } from 'react'

export function TableScroll({ className, label, children }) {
  const region = useRef(null)
  const [edges, setEdges] = useState({ left: false, right: false })
  useEffect(() => {
    const node = region.current
    function measure() {
      const left = node.scrollLeft > 1
      const right = node.scrollLeft + node.clientWidth < node.scrollWidth - 1
      setEdges(previous => previous.left === left && previous.right === right ? previous : { left, right })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    observer.observe(node.querySelector('table'))
    node.addEventListener('scroll', measure)
    return () => {
      observer.disconnect()
      node.removeEventListener('scroll', measure)
    }
  }, [])
  function scroll(direction) {
    const node = region.current
    node.scrollBy({ left: direction * node.clientWidth * 0.65, behavior: 'smooth' })
  }
  return <>
    {(edges.left || edges.right) && <div className="table-scroll-controls">
      <button type="button" disabled={!edges.left} onClick={() => scroll(-1)} aria-label="Previous columns">←</button>
      <span>Scroll columns</span>
      <button type="button" disabled={!edges.right} onClick={() => scroll(1)} aria-label="Next columns">→</button>
    </div>}
    <div className={className} ref={region} tabIndex={0} role="region" aria-label={label}>{children}</div>
  </>
}
