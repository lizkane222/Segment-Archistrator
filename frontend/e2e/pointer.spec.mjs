/*
 * Where things land relative to the cursor.
 *
 * The app is drawn at CSS zoom 0.8 (ui/uiScale.js). React Flow measures the pointer in drawn pixels
 * and its own transform in layout pixels, so under that zoom a dropped component, a dragged node and
 * a moved connector end all landed short of the cursor -- by 20%, growing with the distance travelled.
 * jsdom has no layout and cannot see any of that, which is why this is a browser test.
 *
 * Every test runs at 0.8 (the default) and at 1 (where it has always worked), so a failure at 0.8
 * alone is the zoom and a failure at both is the test.
 */
import { expect, test } from '@playwright/test'

import { centre, dragPointer, dropTile, flowNodes, openBlankCanvas } from './helpers.mjs'

/* A pointer drag has to cross React Flow's own drag threshold before the node follows, so a little
   less than the full distance is expected. Under the bug the shortfall was ~20% of the distance. */
const TOLERANCE = 12

for (const scale of [0.8, 1]) {
  test.describe(`at UI scale ${scale}`, () => {
    test.beforeEach(async ({ page }) => {
      await openBlankCanvas(page, { scale })
      /* The first component refits the view and brings the notes lane in, which moves the canvas; the
         second lands on a settled one. */
      const pane = await page.locator('.react-flow__pane').first().boundingBox()
      await dropTile(page, 'Custom component', pane.x + pane.width * 0.3, pane.y + pane.height * 0.35)
      await expect(flowNodes(page)).toHaveCount(1)
      /* Zoomed out so there is empty canvas around it to drop on, drag across and pan over. */
      for (let step = 0; step < 3; step += 1) await page.locator('.react-flow__controls-zoomout').click()
      await page.waitForTimeout(800)
    })

    /* A point in the pane, as fractions of its size -- the pane's place on the page moves with the
       notes lane and the inspector, so nothing here is an absolute coordinate. */
    /* A node's corner relative to the pane's. The notes lane comes and goes above the canvas as things
       are selected, which moves both together; measured from the pane, only the gesture shows. */
    const cornerInPane = async (page, node) => {
      const [box, pane] = await Promise.all([node.boundingBox(), page.locator('.react-flow__pane').first().boundingBox()])
      return { x: box.x - pane.x, y: box.y - pane.y }
    }

    const inPane = async (page, fx, fy) => {
      const pane = await page.locator('.react-flow__pane').first().boundingBox()
      return { x: pane.x + pane.width * fx, y: pane.y + pane.height * fy }
    }

    test('a component dropped from the palette lands under the cursor', async ({ page }) => {
      const target = await inPane(page, 0.75, 0.6)
      await dropTile(page, 'Custom component', target.x, target.y)
      await expect(flowNodes(page)).toHaveCount(2)
      const dropped = await centre(flowNodes(page).nth(1))
      expect(Math.abs(dropped.x - target.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(dropped.y - target.y)).toBeLessThanOrEqual(2)
    })

    test('a dragged node follows the cursor', async ({ page }) => {
      const node = flowNodes(page).first()
      const before = await cornerInPane(page, node)
      const grab = await centre(node)
      await dragPointer(page, grab, { x: grab.x + 200, y: grab.y + 80 })
      const after = await cornerInPane(page, node)
      expect(after.x - before.x).toBeGreaterThan(200 - TOLERANCE)
      expect(after.x - before.x).toBeLessThanOrEqual(200 + 2)
      expect(after.y - before.y).toBeGreaterThan(80 - TOLERANCE)
      expect(after.y - before.y).toBeLessThanOrEqual(80 + 2)
    })

    test('panning the canvas follows the cursor', async ({ page }) => {
      const node = flowNodes(page).first()
      const before = await cornerInPane(page, node)
      const empty = await inPane(page, 0.6, 0.3)
      await dragPointer(page, empty, { x: empty.x - 160, y: empty.y - 90 })
      const after = await cornerInPane(page, node)
      expect(before.x - after.x).toBeGreaterThan(160 - TOLERANCE)
      expect(before.x - after.x).toBeLessThanOrEqual(160 + 2)
      expect(before.y - after.y).toBeGreaterThan(90 - TOLERANCE)
    })

    test('a connector end being moved stays under the cursor', async ({ page }) => {
      /* Upper right, clear of the minimap in the corner below. */
      const second = await inPane(page, 0.85, 0.2)
      await dropTile(page, 'Custom component', second.x, second.y)
      await expect(flowNodes(page)).toHaveCount(2)
      await page.waitForTimeout(500)

      const handle = (node, side, role) => node.locator(`.react-flow__handle.${role}.react-flow__handle-${side}`).first()
      const [a, b] = [flowNodes(page).nth(0), flowNodes(page).nth(1)]
      const from = await centre(handle(a, 'right', 'source'))
      const to = await centre(handle(b, 'left', 'target'))
      await dragPointer(page, from, to)
      await expect(page.locator('.react-flow__edge')).toHaveCount(1)

      /* The end's grip shows once the connector is selected or hovered. Aimed at the stroke itself:
         the connector's bounding box is mostly empty. */
      const mid = await page.locator('.react-flow__edge path').first().evaluate((path) => {
        const point = path.getPointAtLength(path.getTotalLength() / 2)
        const ctm = path.getScreenCTM()
        return { x: ctm.a * point.x + ctm.e, y: ctm.d * point.y + ctm.f }
      })
      await page.mouse.click(mid.x, mid.y)
      const grip = page.getByTestId('edge-grip-target')
      await expect(grip).toBeVisible()

      await page.mouse.move(...Object.values(await centre(grip)))
      await page.mouse.down()
      for (const target of [await inPane(page, 0.5, 0.1), await inPane(page, 0.6, 0.45), await inPane(page, 0.15, 0.2)]) {
        await page.mouse.move(target.x, target.y, { steps: 10 })
        const held = await centre(page.getByTestId('edge-grip-target'))
        expect(Math.abs(held.x - target.x)).toBeLessThanOrEqual(3)
        expect(Math.abs(held.y - target.y)).toBeLessThanOrEqual(3)
      }
      await page.mouse.up()
    })
  })
}

test('the walkthrough toolbar is there with no paths', async ({ page }) => {
  await openBlankCanvas(page)
  const toolbar = page.getByRole('region', { name: 'Event walkthrough' })
  await expect(toolbar).toBeVisible()
  await expect(toolbar.getByText('New path')).toBeVisible()
})

/*
 * A component dropped where it does not fit grows its zone, the zones around that, and moves the
 * zone below out of the way by the same amount -- the gap between them stays what it was.
 */
test('dropping into a full zone grows it and moves the zone below, keeping the gap', async ({ page }) => {
  await openBlankCanvas(page)
  await page.locator('input[type=file]').first().setInputFiles(new URL('./fixtures/zones.json', import.meta.url).pathname)
  await expect(page.locator('.react-flow__node-zone')).toHaveCount(4)
  /* Zoomed out so the zone that gets pushed down stays on screen -- off-screen nodes are not rendered. */
  for (let step = 0; step < 3; step += 1) await page.locator('.react-flow__controls-zoomout').click()
  await page.waitForTimeout(800)

  const zone = (id) => page.locator(`.react-flow__node-zone[data-id="zone-${id}"]`)
  const box = async (id) => zone(id).boundingBox()
  const gapBetween = async () => {
    const [connections, warehouse] = [await box('connections'), await box('warehouse')]
    return warehouse.y - (connections.y + connections.height)
  }
  const gapBefore = await gapBetween()
  const destinationsBefore = await box('destinations')

  /* Onto the lower edge of Destinations, so the card hangs over it. */
  await dropTile(page, 'Custom component', destinationsBefore.x + destinationsBefore.width / 2, destinationsBefore.y + destinationsBefore.height - 10)
  await expect(flowNodes(page)).toHaveCount(2)
  await page.waitForTimeout(500)

  const destinationsAfter = await box('destinations')
  expect(destinationsAfter.height).toBeGreaterThan(destinationsBefore.height)
  expect(Math.abs((await gapBetween()) - gapBefore)).toBeLessThanOrEqual(1)
  const [connections, destinations] = [await box('connections'), destinationsAfter]
  expect(connections.y + connections.height).toBeGreaterThanOrEqual(destinations.y + destinations.height)
})

test('dragging a component to a zone edge grows the zone and moves the zone below, keeping the gap', async ({ page }) => {
  await openBlankCanvas(page)
  await page.locator('input[type=file]').first().setInputFiles(new URL('./fixtures/zones.json', import.meta.url).pathname)
  await expect(page.locator('.react-flow__node-zone')).toHaveCount(4)
  for (let step = 0; step < 3; step += 1) await page.locator('.react-flow__controls-zoomout').click()
  await page.waitForTimeout(800)

  const zone = (id) => page.locator(`.react-flow__node-zone[data-id="zone-${id}"]`)
  const gapBetween = async () => {
    const [connections, warehouse] = [await zone('connections').boundingBox(), await zone('warehouse').boundingBox()]
    return warehouse.y - (connections.y + connections.height)
  }
  const gapBefore = await gapBetween()
  const destinations = await zone('destinations').boundingBox()
  const card = flowNodes(page).first()
  const grab = await centre(card)

  /* Past the bottom of Destinations: the card hangs over the edge, so the zone has to give. */
  await dragPointer(page, grab, { x: grab.x, y: destinations.y + destinations.height - 4 })
  await page.waitForTimeout(500)

  expect((await zone('destinations').boundingBox()).height).toBeGreaterThan(destinations.height)
  expect(Math.abs((await gapBetween()) - gapBefore)).toBeLessThanOrEqual(1)
})

/*
 * The shape of a real hand-arranged diagram: Warehouse already tucks under the bottom of Connections
 * (which is why "past the edge" is measured from a zone's midpoint). Dragging a card down inside
 * Destinations grows Destinations and Connections, and Warehouse has to move with the growth.
 */
test('a neighbour already tucked under the growing zone still moves with it', async ({ page }) => {
  await openBlankCanvas(page)
  await page.locator('input[type=file]').first().setInputFiles(new URL('./fixtures/nrf-zones.json', import.meta.url).pathname)
  await expect(page.locator('.react-flow__node-zone')).toHaveCount(4)
  for (let step = 0; step < 2; step += 1) await page.locator('.react-flow__controls-zoomout').click()
  await page.waitForTimeout(800)

  const zone = (id) => page.locator(`.react-flow__node-zone[data-id="zone-${id}"]`)
  const gap = async () => {
    const [connections, warehouse] = [await zone('connections').boundingBox(), await zone('warehouse~2'.replace('warehouse~2', 'warehouses~2')).boundingBox()]
    return warehouse.y - (connections.y + connections.height)
  }
  const gapBefore = await gap()
  const connectionsBefore = await zone('connections').boundingBox()

  const card = page.locator('.react-flow__node[data-id="manual:destination:333bc7ce"]')
  const grab = await centre(card)
  await dragPointer(page, grab, { x: grab.x + 15, y: grab.y + 60 })
  await page.waitForTimeout(600)

  expect((await zone('connections').boundingBox()).height).toBeGreaterThan(connectionsBefore.height)
  expect(Math.abs((await gap()) - gapBefore)).toBeLessThanOrEqual(1.5)
})

test('moving a zone over its sibling zones makes them give way, as a row', async ({ page }) => {
  await openBlankCanvas(page)
  await page.locator('input[type=file]').first().setInputFiles(new URL('./fixtures/sibling-zones.json', import.meta.url).pathname)
  await expect(page.locator('.react-flow__node-zone')).toHaveCount(4)
  for (let step = 0; step < 2; step += 1) await page.locator('.react-flow__controls-zoomout').click()
  await page.waitForTimeout(800)

  const zone = (id) => page.locator(`.react-flow__node-zone[data-id="zone-${id}"]`)
  const [unifyBefore, engageBefore] = [await zone('unify').boundingBox(), await zone('engage').boundingBox()]
  const warehouse = await zone('warehouses').boundingBox()

  /* By the header strip, which is the only part of a zone that drags. */
  const handle = await zone('warehouses').locator('.zone-handle').first().boundingBox()
  const grab = { x: handle.x + 20, y: handle.y + handle.height / 2 }
  await dragPointer(page, grab, { x: grab.x, y: grab.y + (unifyBefore.y - warehouse.y) + 20 })
  await page.waitForTimeout(600)

  const [moved, unify, engage] = [await zone('warehouses').boundingBox(), await zone('unify').boundingBox(), await zone('engage').boundingBox()]
  expect(moved.y).toBeGreaterThan(warehouse.y)
  /* Unify and Engage are clear of Warehouse... */
  expect(unify.y).toBeGreaterThanOrEqual(moved.y + moved.height)
  expect(engage.y).toBeGreaterThanOrEqual(moved.y + moved.height)
  /* ...and still level with one another. */
  expect(Math.abs(unify.y - engage.y)).toBeLessThanOrEqual(1)
  expect(unify.y).toBeGreaterThan(unifyBefore.y)
  expect(engage.y).toBeGreaterThan(engageBefore.y)
})

/*
 * A connector must never run through the body of either component it joins -- that reads as it landing
 * in the middle of the card. Moved about every way, in a diagram whose connectors all carry stored side
 * anchors (so Auto cannot re-face them), none may.
 */
test('connectors never run through the components they join', async ({ page }) => {
  await openBlankCanvas(page)
  await page.locator('input[type=file]').first().setInputFiles(new URL('./fixtures/e2e-connections.json', import.meta.url).pathname)
  await expect(page.locator('.react-flow__edge')).toHaveCount(4)
  await page.locator('.react-flow__controls-fitview').click()
  await page.waitForTimeout(800)

  const crossings = () =>
    page.evaluate(() => {
      const boxes = Object.fromEntries(
        [...document.querySelectorAll('.react-flow__node:not(.react-flow__node-zone)')].map((node) => {
          const r = node.getBoundingClientRect()
          return [node.dataset.id, { l: r.left + 3, t: r.top + 3, r: r.right - 3, b: r.bottom - 3 }]
        }),
      )
      const found = []
      for (const edge of document.querySelectorAll('.react-flow__edge')) {
        const [source, target] = (edge.dataset.id ?? '').replace(/^xy-edge__/, '').split('->')
        const path = edge.querySelector('path')
        if (!path) continue
        const ctm = path.getScreenCTM()
        for (let at = 0; at <= path.getTotalLength(); at += 2) {
          const p = path.getPointAtLength(at)
          const x = ctm.a * p.x + ctm.e
          const y = ctm.d * p.y + ctm.f
          for (const id of [source, target]) {
            const b = boxes[id]
            if (b && x > b.l && x < b.r && y > b.t && y < b.b) found.push(`${edge.dataset.id} through ${id}`)
          }
        }
      }
      return [...new Set(found)]
    })

  const move = async (id, dx, dy) => {
    const grab = await centre(page.locator(`.react-flow__node[data-id="${id}"]`))
    await dragPointer(page, grab, { x: grab.x + dx, y: grab.y + dy })
    await page.waitForTimeout(400)
  }

  expect(await crossings()).toEqual([])
  for (const [id, dx, dy] of [
    ['ph:mapping', -150, 120],
    ['ph:destination', 0, -120],
    ['ph:source-web', 150, 130],
    ['ph:destination', -200, 50],
  ]) {
    await move(id, dx, dy)
    expect(await crossings()).toEqual([])
  }
})
