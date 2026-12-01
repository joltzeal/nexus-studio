import { useLayoutEffect, useRef, useState } from 'react'

/**
 * Minimalist, borderless horizontal scrollbar floating inside the bottom inset
 * of `.list-tile` whenever the table overflows horizontally (`scrollWidth > clientWidth`).
 * Matches `app.css`'s 4px native `--scrollbar-thumb` aesthetic while remaining
 * persistently visible on wide multi-column tables even on macOS overlay-scrollbar setups.
 */
export function PersistentHorizontalScrollbar({
  scrollRef,
  gridRef,
  layoutKey,
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  gridRef: React.RefObject<HTMLDivElement | null>
  layoutKey: string
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const [metrics, setMetrics] = useState<{
    overflows: boolean
    clientWidth: number
    scrollWidth: number
    scrollLeft: number
  }>({
    overflows: false,
    clientWidth: 0,
    scrollWidth: 0,
    scrollLeft: 0,
  })

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return

    const sync = () => {
      const cw = el.clientWidth
      const sw = Math.max(
        el.scrollWidth,
        gridRef.current?.offsetWidth ?? 0,
        Number.parseFloat(gridRef.current?.style.minWidth ?? '0') || 0,
      )
      const overflows = cw > 0 && sw > cw + 1
      const sl = el.scrollLeft
      setMetrics((prev) =>
        prev.overflows === overflows &&
        prev.clientWidth === cw &&
        prev.scrollWidth === sw &&
        Math.abs(prev.scrollLeft - sl) < 0.5
          ? prev
          : { overflows, clientWidth: cw, scrollWidth: sw, scrollLeft: sl },
      )
    }

    sync()
    el.addEventListener('scroll', sync, { passive: true })
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    if (gridRef.current) ro.observe(gridRef.current)

    return () => {
      el.removeEventListener('scroll', sync)
      ro.disconnect()
    }
  }, [scrollRef, gridRef, layoutKey])

  if (!metrics.overflows) return null

  const maxScroll = Math.max(1, metrics.scrollWidth - metrics.clientWidth)
  const ratio = Math.min(1, metrics.clientWidth / metrics.scrollWidth)
  const thumbPercent = Math.max(8, ratio * 100)
  const progress = Math.min(1, Math.max(0, metrics.scrollLeft / maxScroll))
  const leftPercent = progress * (100 - thumbPercent)

  return (
    <div
      data-persistent-x-scrollbar
      role="scrollbar"
      aria-label="表格横向滚动条"
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={Math.round(maxScroll)}
      aria-valuenow={Math.round(metrics.scrollLeft)}
      className="group/xbar pointer-events-auto absolute right-3 bottom-[3px] left-3 z-10 flex h-[10px] select-none items-center"
    >
      <div
        ref={trackRef}
        className="relative flex h-full w-full cursor-pointer items-center rounded-full"
        onPointerDown={(e) => {
          const el = scrollRef.current
          const track = trackRef.current
          if (!el || !track || e.target === thumbRef.current) return
          e.preventDefault()
          const rect = track.getBoundingClientRect()
          if (rect.width <= 0) return
          const thumbPx = (thumbPercent / 100) * rect.width
          const travel = Math.max(1, rect.width - thumbPx)
          const targetX = e.clientX - rect.left - thumbPx / 2
          const nextRatio = Math.min(1, Math.max(0, targetX / travel))
          el.scrollLeft = nextRatio * maxScroll
        }}
      >
        <div
          ref={thumbRef}
          style={{
            width: `${thumbPercent}%`,
            marginLeft: `${leftPercent}%`,
            backgroundColor: dragging
              ? 'var(--scrollbar-thumb-hover, var(--scrollbar-thumb))'
              : 'var(--scrollbar-thumb)',
          }}
          className={`rounded-full transition-[height,opacity,background-color] ${
            dragging
              ? 'h-[6px] cursor-grabbing opacity-100'
              : 'h-[4px] cursor-grab opacity-75 group-hover/xbar:h-[6px] group-hover/xbar:opacity-100'
          }`}
          onPointerDown={(e) => {
            const el = scrollRef.current
            const track = trackRef.current
            const thumb = thumbRef.current
            if (!el || !track || !thumb) return
            e.preventDefault()
            e.stopPropagation()
            setDragging(true)
            const pointerId = e.pointerId
            thumb.setPointerCapture(pointerId)
            const startX = e.clientX
            const startScroll = el.scrollLeft
            const trackWidth = track.getBoundingClientRect().width
            const thumbWidth = thumb.getBoundingClientRect().width
            const travel = Math.max(1, trackWidth - thumbWidth)

            const onMove = (moveEvent: PointerEvent) => {
              const dx = moveEvent.clientX - startX
              el.scrollLeft = Math.min(
                maxScroll,
                Math.max(0, startScroll + (dx / travel) * maxScroll),
              )
            }
            const onUp = () => {
              setDragging(false)
              thumb.removeEventListener('pointermove', onMove)
              thumb.removeEventListener('pointerup', onUp)
              thumb.removeEventListener('pointercancel', onUp)
            }
            thumb.addEventListener('pointermove', onMove)
            thumb.addEventListener('pointerup', onUp)
            thumb.addEventListener('pointercancel', onUp)
          }}
        />
      </div>
    </div>
  )
}
