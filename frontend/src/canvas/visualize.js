/*
 * "Visualize all": a whole workspace as one readable diagram.
 *
 * `buildLayout`'s own fallback puts every kind in a single column, which is fine for a template's
 * dozen components and unreadable for a real workspace -- three hundred destinations stack into a
 * column tens of thousands of pixels tall. This lays each pipeline stage out as a grid instead,
 * wrapping at a row count chosen from the largest stage so the result is roughly as wide as it is
 * tall, and orders cards so related ones sit together: a destination next to the source it hangs
 * off, an audience next to its space.
 *
 * Pure: it returns a stored-graph shape (zone-local positions, zones with geometry) that the
 * ordinary `replace` path renders as-is.
 */

import { groupKey } from './grouping.js'
import { NODE_HEIGHT, NODE_WIDTH, ROW_GAP, ZONE_GAP, ZONE_PADDING_BOTTOM, ZONE_PADDING_TOP, ZONE_PADDING_X } from './layout.js'

/* Left to right, the order data moves in. A kind not listed gets a stage of its own after these. */
const STAGES = [
  ['source'],
  ['source_function', 'source_insert_function'],
  ['destination_filter'],
  ['destination_insert_function'],
  ['destination_function'],
  ['destination'],
  ['warehouse'],
  ['reverse_etl_model'],
  ['space'],
  ['computed_trait'],
  ['audience'],
  ['journey'],
]

const SUB_COLUMN_GAP = 24
const STAGE_GAP = 120
const MIN_ROWS = 6
const MAX_ROWS = 24
const ROW_PITCH = NODE_HEIGHT + ROW_GAP

/* The products a workspace's components are filed under, in reading order. Connections spans the
   top; the rest sit side by side beneath it. */
const CONTAINER = 'segment'

export function rowsFor(largestStage) {
  return Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.ceil(Math.sqrt(largestStage * 1.2))))
}

const byName = (a, b) =>
  String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, { sensitivity: 'base' })

function stageIndexOf(kind, extra) {
  const index = STAGES.findIndex((kinds) => kinds.includes(kind))
  if (index >= 0) return index
  if (!extra.has(kind)) extra.set(kind, STAGES.length + extra.size)
  return extra.get(kind)
}

/*
 * The order cards are read in.
 *
 * A card that belongs to something else -- a destination to its source, a model to its warehouse
 * source, a trait or audience to its space -- sorts by its owner's position first, so filling the
 * grid column by column keeps each owner's dependents in one block. Then by type, then name.
 */
function ordered(nodes) {
  const sources = nodes.filter((n) => n.kind === 'source').sort(compareByType)
  const sourceIndex = new Map(sources.map((n, i) => [n.segmentId, i]))
  const spaces = nodes.filter((n) => n.kind === 'space').sort(byName)
  const spaceIndex = new Map(spaces.map((n, i) => [n.segmentId, i]))

  const anchor = (node) => {
    if (node.sourceId && sourceIndex.has(node.sourceId)) return sourceIndex.get(node.sourceId)
    if (node.spaceId && spaceIndex.has(node.spaceId)) return spaceIndex.get(node.spaceId)
    return Number.MAX_SAFE_INTEGER
  }

  return (list) =>
    [...list].sort((a, b) => anchor(a) - anchor(b) || compareByType(a, b))
}

function compareByType(a, b) {
  return String(groupKey(a).key).localeCompare(String(groupKey(b).key)) || byName(a, b)
}

/* One zone's components as a grid of stages. Positions are zone-local. */
function layZone(nodes, rows, sort) {
  const extra = new Map()
  const stages = new Map()
  for (const node of nodes) {
    const index = stageIndexOf(node.kind, extra)
    if (!stages.has(index)) stages.set(index, [])
    stages.get(index).push(node)
  }

  const placed = []
  let x = ZONE_PADDING_X
  let usedRows = 0
  for (const index of [...stages.keys()].sort((a, b) => a - b)) {
    const items = sort(stages.get(index))
    const columns = Math.ceil(items.length / rows)
    items.forEach((node, i) => {
      const column = Math.floor(i / rows)
      const row = i % rows
      placed.push({
        ...node,
        position: {
          x: x + column * (NODE_WIDTH + SUB_COLUMN_GAP),
          y: ZONE_PADDING_TOP + row * ROW_PITCH,
        },
      })
    })
    usedRows = Math.max(usedRows, Math.min(rows, items.length))
    x += columns * NODE_WIDTH + (columns - 1) * SUB_COLUMN_GAP + STAGE_GAP
  }

  const width = x - STAGE_GAP + ZONE_PADDING_X
  const height = ZONE_PADDING_TOP + usedRows * ROW_PITCH - ROW_GAP + ZONE_PADDING_BOTTOM
  return { nodes: placed, width, height }
}

/**
 * A workspace graph -> a diagram, ready for `replace`.
 *
 * @param graph     `/api/workspace/graph` output: `{nodes, edges}`
 * @param topology  `/api/meta/topology`, for the zones' labels and nesting
 */
export function visualizeWorkspace(graph, topology) {
  const zoneSpecs = new Map((topology?.zones ?? []).map((zone) => [zone.id, zone]))
  const all = (graph?.nodes ?? []).filter((node) => node?.id)
  const sort = ordered(all)

  const byZone = new Map()
  const loose = []
  for (const node of all) {
    if (node.zone && zoneSpecs.has(node.zone) && node.zone !== CONTAINER) {
      if (!byZone.has(node.zone)) byZone.set(node.zone, [])
      byZone.get(node.zone).push(node)
    } else {
      loose.push({ ...node, zone: null })
    }
  }

  const largest = Math.max(
    1,
    ...[...byZone.values()].flatMap((nodes) => {
      const counts = new Map()
      for (const node of nodes) counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1)
      return [...counts.values()]
    }),
  )
  const rows = rowsFor(largest)

  const laid = new Map()
  for (const [zoneId, nodes] of byZone) laid.set(zoneId, layZone(nodes, rows, sort))

  /* Connections across the top when present, every other product beside each other below it, in
     the topology's own order. */
  const zoneOrder = [...byZone.keys()].sort(
    (a, b) => (zoneSpecs.get(a).order ?? 0) - (zoneSpecs.get(b).order ?? 0),
  )
  const head = zoneOrder.includes('connections') ? ['connections'] : zoneOrder.slice(0, 1)
  const rest = zoneOrder.filter((id) => !head.includes(id))

  const insideContainer = zoneSpecs.has(CONTAINER)
  const origin = insideContainer ? { x: ZONE_PADDING_X, y: ZONE_PADDING_TOP } : { x: 0, y: 0 }
  const zones = []
  let bottom = origin.y
  let right = origin.x

  for (const zoneId of head) {
    const box = laid.get(zoneId)
    zones.push(zoneOf(zoneSpecs.get(zoneId), origin, box, insideContainer))
    bottom = origin.y + box.height + ZONE_GAP
    right = Math.max(right, origin.x + box.width)
  }
  let x = origin.x
  let rowBottom = bottom
  for (const zoneId of rest) {
    const box = laid.get(zoneId)
    zones.push(zoneOf(zoneSpecs.get(zoneId), { x, y: bottom }, box, insideContainer))
    x += box.width + ZONE_GAP
    right = Math.max(right, x - ZONE_GAP)
    rowBottom = Math.max(rowBottom, bottom + box.height + ZONE_GAP)
  }

  if (insideContainer && zones.length) {
    const container = zoneSpecs.get(CONTAINER)
    zones.unshift({
      ...withoutGeometry(container),
      parent: null,
      position: { x: 0, y: 0 },
      width: right + ZONE_PADDING_X,
      height: rowBottom - ZONE_GAP + ZONE_PADDING_BOTTOM,
    })
  }

  const containerHeight = zones[0]?.height ?? 0
  const nodes = [
    ...[...laid.values()].flatMap((box) => box.nodes),
    ...loose.map((node, i) => ({
      ...node,
      position: { x: i * (NODE_WIDTH + SUB_COLUMN_GAP), y: containerHeight + ZONE_GAP },
    })),
  ]

  const present = new Set(nodes.map((node) => node.id))
  const edges = (graph?.edges ?? []).filter(
    (edge) => present.has(edge.source) && present.has(edge.target),
  )

  return { nodes, edges, zones, scenarios: [] }
}

function withoutGeometry({ position, width, height, ...spec }) {
  return spec
}

function zoneOf(spec, position, box, insideContainer) {
  return {
    ...withoutGeometry(spec),
    parent: insideContainer ? CONTAINER : null,
    position,
    width: box.width,
    height: box.height,
  }
}

/* ------------------------------------------------------------------------------------------------
 * Adding to a diagram that is already open
 * ---------------------------------------------------------------------------------------------- */

const graphIdOf = (node) =>
  node.kind && node.segmentId && node.bound !== false ? `${node.kind}:${node.segmentId}` : null

/**
 * Put more workspace components into an existing diagram, each in its expected zone.
 *
 * `visualizeWorkspace` builds a whole diagram from nothing; this is the other case. A component
 * whose zone is already on the canvas joins that zone, below what is in it, and the zone (and the
 * zones around it) grows to hold it, pushing whatever sits beneath out of the way. A zone the
 * canvas does not have is added whole, under the Segment container if there is one. Anything
 * already bound on the canvas is skipped, so adding twice cannot duplicate a card.
 *
 * Pure: takes the stored form of the open diagram, returns the stored form to `replace` it with.
 *
 * @param current   `serializeGraph` output for the open diagram
 * @param picked    workspace graph nodes to add
 * @param edges     the workspace graph's edges, so a new card is joined to cards already drawn
 * @returns `{ graph, added }`
 */
export function addToDiagram(current, picked, edges, topology) {
  const have = new Set((current?.nodes ?? []).map(graphIdOf).filter(Boolean))
  const fresh = (picked ?? []).filter((node) => node?.id && !have.has(node.id))
  if (!fresh.length) return { graph: current, added: 0 }

  const built = visualizeWorkspace({ nodes: fresh, edges: [] }, topology)
  const zones = (current.zones ?? []).map((zone) => ({ ...zone, position: { ...zone.position } }))
  const byId = new Map(zones.map((zone) => [zone.id, zone]))
  const nodes = (current.nodes ?? []).map((node) => ({ ...node, position: { ...node.position } }))

  const bottomOfChildren = (zoneId) =>
    nodes
      .filter((node) => node.zone === zoneId)
      .reduce((max, node) => Math.max(max, node.position.y + (node.size?.height ?? NODE_HEIGHT)), 0)

  /* Make a zone at least this big; if it got taller, slide its siblings below it down by the same
     amount, then make sure its parent still contains it -- recursively, so the Segment container
     grows when Connections does. */
  const grow = (zone, width, height) => {
    const oldBottom = zone.position.y + zone.height
    zone.width = Math.max(zone.width, width)
    const delta = Math.max(0, height - zone.height)
    zone.height = Math.max(zone.height, height)
    if (delta > 0) {
      for (const other of zones) {
        if (other === zone || (other.parent ?? null) !== (zone.parent ?? null)) continue
        const overlapsX =
          other.position.x < zone.position.x + zone.width && zone.position.x < other.position.x + other.width
        if (overlapsX && other.position.y >= oldBottom - 1) other.position.y += delta
      }
    }
    const parent = zone.parent ? byId.get(zone.parent) : null
    if (parent) {
      grow(
        parent,
        zone.position.x + zone.width + ZONE_PADDING_X,
        zone.position.y + zone.height + ZONE_PADDING_BOTTOM,
      )
    }
  }

  const absoluteBottom = () => {
    const rootBottoms = zones.filter((z) => !z.parent).map((z) => z.position.y + z.height)
    const looseBottoms = nodes.filter((n) => !n.zone).map((n) => n.position.y + NODE_HEIGHT)
    return Math.max(0, ...rootBottoms, ...looseBottoms)
  }

  const container = built.zones.find((zone) => zone.parent === null && zone.id === CONTAINER)
  const containerHere = container && byId.has(CONTAINER)

  /* A built container the canvas does not have comes whole, below everything, with its zones. */
  let blockShift = null
  if (container && !containerHere) {
    blockShift = absoluteBottom() > 0 ? absoluteBottom() + ZONE_GAP : 0
  }

  const added = []
  const shifts = new Map() // zone id -> how far its new cards move down inside it

  for (const zone of built.zones) {
    if (container && zone.id === CONTAINER) {
      if (!containerHere) {
        const placed = { ...zone, position: { x: 0, y: blockShift } }
        zones.push(placed)
        byId.set(placed.id, placed)
      }
      continue
    }
    if (byId.has(zone.id)) {
      /* Already drawn: the new cards go beneath its existing ones. */
      const existing = byId.get(zone.id)
      const below = bottomOfChildren(zone.id)
      const dy = below ? below + ROW_GAP - ZONE_PADDING_TOP : 0
      shifts.set(zone.id, dy)
      grow(existing, zone.width, dy + zone.height)
    } else if (container && !containerHere) {
      zones.push({ ...zone, position: { ...zone.position } }) // already inside the new container
      byId.set(zone.id, zones[zones.length - 1])
    } else {
      /* A zone the diagram lacks, joining an existing container (or none): below its siblings. */
      const siblings = zones.filter((z) => (z.parent ?? null) === (zone.parent ?? null))
      const below = siblings.length ? Math.max(...siblings.map((z) => z.position.y + z.height)) + ZONE_GAP : null
      const placed = {
        ...zone,
        position: zone.parent
          ? { x: ZONE_PADDING_X, y: below ?? ZONE_PADDING_TOP }
          : { x: 0, y: below ?? 0 },
      }
      zones.push(placed)
      byId.set(placed.id, placed)
      if (placed.parent && byId.has(placed.parent)) {
        grow(
          byId.get(placed.parent),
          placed.position.x + placed.width + ZONE_PADDING_X,
          placed.position.y + placed.height + ZONE_PADDING_BOTTOM,
        )
      }
    }
  }

  const looseBase = absoluteBottom() + ZONE_GAP
  for (const node of built.nodes) {
    const position = { ...node.position }
    if (node.zone && shifts.has(node.zone)) position.y += shifts.get(node.zone)
    if (!node.zone) position.y = looseBase
    nodes.push({ ...node, position })
    added.push(node)
  }

  /* Edges to what is new, from either end, including to cards that were already on the canvas
     (the canvas's id for a bound card is its kind and segmentId, which is the graph id). */
  const known = new Set([...nodes.map((n) => n.id), ...have])
  const canvasId = new Map()
  for (const node of current.nodes ?? []) {
    const gid = graphIdOf(node)
    if (gid) canvasId.set(gid, node.id)
  }
  const resolve = (id) => (nodes.some((n) => n.id === id) ? id : canvasId.get(id))
  const newIds = new Set(built.nodes.map((n) => n.id))
  const seen = new Set((current.edges ?? []).map((e) => e.id))
  const newEdges = []
  for (const edge of edges ?? []) {
    if (!newIds.has(edge.source) && !newIds.has(edge.target)) continue
    const source = resolve(edge.source)
    const target = resolve(edge.target)
    if (!source || !target || !known.has(source) || !known.has(target)) continue
    const id = `${source}->${target}`
    if (seen.has(id)) continue
    seen.add(id)
    newEdges.push({ ...edge, id, source, target })
  }

  return {
    graph: { ...current, nodes, zones, edges: [...(current.edges ?? []), ...newEdges] },
    added: added.length,
  }
}
