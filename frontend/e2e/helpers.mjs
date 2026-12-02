/* Shared by the browser tests: a backend that is just enough for the app to boot, and gestures. */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const topology = fs.readFileSync(fileURLToPath(new URL('./fixtures/topology.json', import.meta.url)), 'utf8')

/** Boot the app with a stubbed API, at a given UI scale, on a blank canvas. */
export async function openBlankCanvas(page, { scale = 0.8 } = {}) {
  await page.addInitScript((value) => localStorage.setItem('segment-builder:pref:ui-scale', JSON.stringify(value)), scale)
  await page.route('**/api/**', (route) => {
    const url = route.request().url()
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    if (url.includes('/api/session')) return json({ hasSession: true, anonymous: true, connected: false, auth: {} })
    if (url.includes('/api/meta/topology')) return route.fulfill({ status: 200, contentType: 'application/json', body: topology })
    return json([])
  })
  await page.goto('/')
  await page.getByText('Start from an empty canvas').click()
}

/*
 * Drop a palette tile on the page at (x, y), as the browser would. Synthetic because Playwright's own
 * drag does not carry a DataTransfer through an HTML5 drag; the coordinates are what is being tested
 * and they are passed through untouched.
 */
export async function dropTile(page, label, x, y) {
  await page.evaluate(
    ({ label, x, y }) => {
      const tile = [...document.querySelectorAll('[draggable="true"]')].find((el) => el.textContent.includes(label))
      const data = new DataTransfer()
      tile.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }))
      const over = document.elementFromPoint(x, y)
      const init = { bubbles: true, cancelable: true, dataTransfer: data, clientX: x, clientY: y }
      over.dispatchEvent(new DragEvent('dragover', init))
      over.dispatchEvent(new DragEvent('drop', init))
    },
    { label, x, y },
  )
}

export const flowNodes = (page) => page.locator('.react-flow__node:not(.react-flow__node-zone)')

export async function centre(locator) {
  const box = await locator.boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Hold on `from`, move to `to` in steps, release. */
export async function dragPointer(page, from, to, { release = true } = {}) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 20 })
  if (release) await page.mouse.up()
}
