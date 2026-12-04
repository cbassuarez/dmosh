import { forwardRef, useId, type CSSProperties } from 'react'

// The visible digits also mask the video underneath them. The playback clock
// updates the SVG text and data-time together without rebuilding the toolbar.
export default forwardRef<HTMLSpanElement, { label: string }>(function TransportClock({ label }, ref) {
  const id = 'clock-' + useId().replace(/:/g, '')
  return <span ref={ref} className="preview-transport-clock" data-time={label} aria-hidden="true"
    style={{ '--clock-mask': `url("#${id}")` } as CSSProperties}>
    <svg width="0" height="0" focusable="false" aria-hidden="true">
      <defs><mask id={id} x="0" y="0" width="1024" height="32" maskUnits="userSpaceOnUse">
        <text x="0" y="1em" fill="white">{label}</text>
      </mask></defs>
    </svg>
  </span>
})
