import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { zoomFromStored, zoomToStored } from './uiScale.js'

describe('stored canvas zoom', () => {
  it('opens a diagram saved at the UI scale at the same apparent size', () => {
    expect(zoomFromStored(1, 0.8)).toBeCloseTo(0.8)
    expect(zoomFromStored(0.841, 0.8)).toBeCloseTo(0.6728)
  })
  it('round-trips', () => {
    expect(zoomToStored(zoomFromStored(0.841, 0.8), 0.8)).toBeCloseTo(0.841)
  })
  it('is a no-op at scale 1 and leaves a missing zoom alone', () => {
    expect(zoomFromStored(0.5, 1)).toBe(0.5)
    expect(zoomFromStored(undefined, 0.8)).toBeUndefined()
  })
})

/* jsdom has no layout, so the real check is the browser test in e2e/pointer.spec.mjs. This only keeps
   the rule it depends on from being deleted by accident -- without it every drag on the canvas lags
   the cursor again at any UI scale below 1. */
describe('the canvas is drawn at CSS zoom 1', () => {
  const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8')
  it('cancels the root zoom inside the flow', () => {
    expect(css).toMatch(/\.react-flow\s*\{[^}]*zoom:\s*calc\(1\s*\/\s*var\(--ui-scale/)
  })
  it('puts the panels laid over the canvas back at the UI scale', () => {
    expect(css).toMatch(/\.react-flow__panel[^{]*\{[^}]*zoom:\s*var\(--ui-scale/)
  })
})
