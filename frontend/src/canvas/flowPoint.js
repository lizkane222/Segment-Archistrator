/*
 * Pointer position -> flow position, correct under the app's CSS `zoom` (see ui/uiScale.js).
 *
 * `#root` is drawn with `zoom: 0.8`. In the browser, mouse coordinates and `getBoundingClientRect`
 * are in *drawn* pixels, while React Flow's transform (`tx`, `ty`, `zoom`) lives in *layout* pixels --
 * `offsetWidth` and friends. `screenToFlowPosition` subtracts one from the other and divides by its
 * own zoom, so every point it returns is off by the factor between the two, and the error grows with
 * distance from the canvas's top-left corner. That is the endpoint that lands inches from the cursor
 * and the palette drop that misses by more the further right and down it is aimed.
 *
 * The factor is measured rather than read from the preference, as the ratio of the flow root's drawn
 * width to its layout width: it is exactly 1 with no zoom (or in a browser that reports both in the
 * same units), so the correction then does nothing at all.
 */

import { useCallback } from 'react'
import { useReactFlow } from '@xyflow/react'

/** The drawn/layout ratio of an element, or 1 when it cannot be told or is implausible. */
export function drawnScale(element) {
  const layout = element?.offsetWidth
  if (!layout) return 1
  const ratio = element.getBoundingClientRect().width / layout
  return Number.isFinite(ratio) && ratio > 0.2 && ratio < 5 && Math.abs(ratio - 1) > 0.005 ? ratio : 1
}

/** `{x, y}` in drawn pixels re-expressed in the layout pixels the flow's transform uses. */
export function toLayoutPoint(point, root) {
  const scale = drawnScale(root)
  if (scale === 1) return point
  const rect = root.getBoundingClientRect()
  return { x: rect.left + (point.x - rect.left) / scale, y: rect.top + (point.y - rect.top) / scale }
}

/* The flow root the point is over; with a split view there are two. */
function rootAt(point) {
  const roots = Array.from(globalThis.document?.querySelectorAll('.react-flow') ?? [])
  return (
    roots.find((root) => {
      const rect = root.getBoundingClientRect()
      return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
    }) ?? roots[0] ?? null
  )
}

/** `useReactFlow()` whose `screenToFlowPosition` is right under CSS zoom. Everything else is untouched. */
export function useFlow() {
  const flow = useReactFlow()
  const { screenToFlowPosition } = flow
  const corrected = useCallback(
    (point, options) => {
      const root = rootAt(point)
      return screenToFlowPosition(root ? toLayoutPoint(point, root) : point, options)
    },
    [screenToFlowPosition],
  )
  return { ...flow, screenToFlowPosition: corrected }
}
