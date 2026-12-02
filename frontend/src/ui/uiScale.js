/*
 * The zoom the whole app is drawn at.
 *
 * Defaults to 80%, which is how this app is used on every screen it runs on; browser zoom would do
 * it but has to be set per site on every machine, and resets in a fresh profile. Stored as a
 * preference so it is one line to change (`localStorage['segment-builder:pref:ui-scale']`, e.g.
 * `1` for 100%) until there is a setting for it.
 *
 * Applied through a CSS variable read by `#root` in tokens.css. Held to a sane range so a bad stored
 * value cannot make the app unreadable or unusably large.
 */

import { preference } from './preferences.js'

export const DEFAULT_UI_SCALE = 0.8
export const MIN_UI_SCALE = 0.5
export const MAX_UI_SCALE = 1.5

export const UI_SCALE = preference('ui-scale', DEFAULT_UI_SCALE)

export function clampScale(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_UI_SCALE
  return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, number))
}

export function applyUiScale(root = globalThis.document?.documentElement) {
  root?.style.setProperty('--ui-scale', String(clampScale(UI_SCALE.get())))
}

/**
 * A stored canvas zoom, as React Flow should be given it.
 *
 * The canvas is drawn at CSS zoom 1 (see the `.react-flow` rule in styles/tokens.css) so the pointer
 * maths is exact, which means a diagram saved when the whole app was drawn at 80% would open 25%
 * larger. Saved zooms stay in "app at the UI scale" terms -- so older files and other people's
 * scales still frame the same -- and these two convert at the edge.
 */
export function zoomFromStored(zoom, scale = clampScale(UI_SCALE.get())) {
  return Number.isFinite(zoom) ? zoom * scale : zoom
}

export function zoomToStored(zoom, scale = clampScale(UI_SCALE.get())) {
  return Number.isFinite(zoom) ? zoom / scale : zoom
}
