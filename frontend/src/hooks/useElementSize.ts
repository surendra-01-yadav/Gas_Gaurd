import { useEffect, useState, type RefObject } from 'react'

export interface ElementSize {
  width: number
  height: number
  ready: boolean
}

/**
 * Observes one element with a single ResizeObserver per hook instance.
 * Dimensions are the real content-box values; a hidden or collapsed element
 * reports 0 and `ready` stays false so callers never initialize a renderer.
 */
export function useElementSize(ref: RefObject<HTMLElement | null>): ElementSize {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0, ready: false })

  useEffect(() => {
    const element = ref.current
    if (!element) return

    let frame = 0
    const apply = () => {
      const width = element.clientWidth
      const height = element.clientHeight
      setSize((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height, ready: width > 0 && height > 0 },
      )
    }
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        apply()
      })
    }

    apply()
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    const onVisibility = () => schedule()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('resize', schedule)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('resize', schedule)
    }
  }, [ref])

  return size
}
