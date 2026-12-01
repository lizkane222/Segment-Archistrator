import { describe, expect, it } from 'vitest'

import { drawnScale, toLayoutPoint } from './flowPoint.js'

const root = (drawn, layout, left = 100, top = 50) => ({
  offsetWidth: layout,
  getBoundingClientRect: () => ({ left, top, width: drawn }),
})

describe('drawnScale', () => {
  it('is the drawn/layout ratio under CSS zoom', () => expect(drawnScale(root(800, 1000))).toBeCloseTo(0.8))
  it('is 1 with no zoom, or when it cannot be measured', () => {
    expect(drawnScale(root(1000, 1000))).toBe(1)
    expect(drawnScale(root(0, 0))).toBe(1)
    expect(drawnScale(null)).toBe(1)
  })
})

describe('toLayoutPoint', () => {
  it('scales the offset from the root up by the zoom', () => {
    const point = toLayoutPoint({ x: 500, y: 250 }, root(800, 1000))
    expect(point.x).toBeCloseTo(100 + 400 / 0.8)
    expect(point.y).toBeCloseTo(50 + 200 / 0.8)
  })
  it('leaves the point alone with no zoom', () => {
    const point = { x: 5, y: 6 }
    expect(toLayoutPoint(point, root(1000, 1000))).toBe(point)
  })
})
