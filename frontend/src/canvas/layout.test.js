/*
 * Layout is where zone membership becomes React Flow structure: a component gets its
 * zone's group node as `parentId`, so moving a zone moves its contents.
 *
 * What is asserted throughout is the *absence* of `extent: 'parent'`. Containment used
 * to be a clamp React Flow enforced; it is advice now, because a component can belong
 * to two products at once and the canvas outside every zone is a working area. The
 * clamp coming back would silently make several features impossible, so it is pinned.
 */

import { describe, expect, it } from 'vitest'

import {
  COMPONENT_Z,
  MIN_ZONE_HEIGHT,
  MIN_ZONE_WIDTH,
  NODE_HEIGHT,
  NODE_WIDTH,
  buildLayout,
  capturePositions,
  captureZones,
  componentSize,
  droppedZoneSize,
  growZones,
  growZonesAndPush,
  makeRoomForMovedZones,
  clampZoneResize,
  minZoneSize,
  orderForFlow,
  EDGE_HANDLE_Z,
  SELECTED_EDGE_LIFT,
  edgeZFor,
  toFlowEdge,
  toFlowNode,
  ZONE_Z,
  zoneDescriptor,
  zoneNodeId,
  zoneSize,
} from './layout.js'
import { serializeEdge } from '../diagram/serialize.js'
import { newTable } from './tables.js'

const ZONES = [
  { id: 'connections', label: 'Connections', order: 0 },
  { id: 'unify', label: 'Unify', order: 1 },
  { id: 'engage', label: 'Engage', order: 2 },
]

const graph = (nodes, edges = []) => ({ zones: ZONES, nodes, edges })

const node = (id, kind, zone, extra = {}) => ({ id, kind, zone, name: id, ...extra })

describe('buildLayout', () => {
  it('emits one group node per zone plus a node per component', () => {
    const { nodes } = buildLayout(
      graph([node('source:a', 'source', 'connections'), node('audience:b', 'audience', 'engage')]),
    )

    const zoneNodes = nodes.filter((n) => n.type === 'zone')
    expect(zoneNodes.map((n) => n.id)).toEqual([
      zoneNodeId('connections'),
      zoneNodeId('unify'),
      zoneNodeId('engage'),
    ])
    expect(nodes.filter((n) => n.type === 'segmentNode')).toHaveLength(2)
  })

  it('parents every component to its own zone without clamping it there', () => {
    const { nodes } = buildLayout(
      graph([node('source:a', 'source', 'connections'), node('trait:t', 'computed_trait', 'unify')]),
    )

    const source = nodes.find((n) => n.id === 'source:a')
    const trait = nodes.find((n) => n.id === 'trait:t')

    expect(source.parentId).toBe(zoneNodeId('connections'))
    expect(trait.parentId).toBe(zoneNodeId('unify'))
    /* `extent: 'parent'` used to be asserted here, because containment was a hard
       guarantee: React Flow clamps a child's drag to its parent's box. It has to be
       absent now -- a component may be dragged into another product or out onto the
       bare canvas, which is what Canvas's onNodeDragStop then re-parents. */
    expect(source.extent).toBeUndefined()
    expect(trait.extent).toBeUndefined()
  })

  it('renders zones in declared order, stacked without overlap', () => {
    const { nodes } = buildLayout(graph([node('source:a', 'source', 'connections')]))
    const zoneNodes = nodes.filter((n) => n.type === 'zone')

    for (let i = 1; i < zoneNodes.length; i += 1) {
      const previous = zoneNodes[i - 1]
      const current = zoneNodes[i]
      expect(current.position.y).toBeGreaterThanOrEqual(previous.position.y + previous.height)
    }
  })

  it('sorts zones by order rather than by array position', () => {
    const shuffled = {
      zones: [ZONES[2], ZONES[0], ZONES[1]],
      nodes: [],
      edges: [],
    }
    const zoneNodes = buildLayout(shuffled).nodes.filter((n) => n.type === 'zone')
    expect(zoneNodes.map((n) => n.data.id)).toEqual(['connections', 'unify', 'engage'])
  })

  it('places nodes in pipeline columns: source left, processing middle, destination right', () => {
    const { nodes } = buildLayout(
      graph([
        node('source:a', 'source', 'connections'),
        node('filter:f', 'destination_filter', 'connections'),
        node('destination:d', 'destination', 'connections'),
      ]),
    )
    const x = (id) => nodes.find((n) => n.id === id).position.x

    expect(x('source:a')).toBeLessThan(x('filter:f'))
    expect(x('filter:f')).toBeLessThan(x('destination:d'))
  })

  it('stacks same-kind nodes vertically without overlapping', () => {
    const { nodes } = buildLayout(
      graph([
        node('source:a', 'source', 'connections'),
        node('source:b', 'source', 'connections'),
        node('source:c', 'source', 'connections'),
      ]),
    )
    const sources = nodes.filter((n) => n.id.startsWith('source:'))

    expect(new Set(sources.map((n) => n.position.x)).size).toBe(1)
    const ys = sources.map((n) => n.position.y).sort((a, b) => a - b)
    for (let i = 1; i < ys.length; i += 1) {
      expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(NODE_HEIGHT)
    }
  })

  it('gives a zone explicit dimensions large enough for its contents', () => {
    /* React Flow does not measure group nodes from their children, so a zone with
       no size collapses and its children render outside the visible box. */
    const { nodes } = buildLayout(
      graph([
        node('source:a', 'source', 'connections'),
        node('source:b', 'source', 'connections'),
        node('destination:d', 'destination', 'connections'),
      ]),
    )
    const zone = nodes.find((n) => n.id === zoneNodeId('connections'))

    expect(zone.width).toBeGreaterThan(NODE_WIDTH)
    expect(zone.height).toBeGreaterThan(NODE_HEIGHT * 2)

    for (const child of nodes.filter((n) => n.parentId === zone.id)) {
      expect(child.position.x + NODE_WIDTH).toBeLessThanOrEqual(zone.width)
      expect(child.position.y + NODE_HEIGHT).toBeLessThanOrEqual(zone.height)
    }
  })

  it('sizes zones top-level rather than in style, where NodeResizer would not see it', () => {
    /* React Flow resolves `node.width ?? node.style.width`, and NodeResizer only
       ever writes the top-level pair. A zone carrying its size in `style` would
       render at one size and serialize at another the moment a handle moved. */
    const zone = buildLayout(graph([])).nodes.find((n) => n.type === 'zone')
    expect(zone.width).toBeGreaterThan(0)
    expect(zone.style?.width).toBeUndefined()
  })

  it('sizes an empty zone rather than collapsing it to zero', () => {
    /* A workspace without Unify is normal. The zone still has to be a visible,
       droppable target. */
    const zone = buildLayout(graph([])).nodes.find((n) => n.id === zoneNodeId('unify'))
    expect(zone.height).toBeGreaterThan(0)
    expect(zone.width).toBeGreaterThan(0)
    expect(zone.data.kindCount).toBe(0)
  })

  it('makes zones movable only by their header strip', () => {
    /* Selectable so the resize handles can appear, draggable so a region can be
       arranged -- but confined to `.zone-handle`, because a draggable backdrop
       would turn a click on empty space inside a zone into a move of the whole
       thing, and would swallow palette drops aimed at the space it covers. */
    const zone = buildLayout(graph([])).nodes.find((n) => n.type === 'zone')
    expect(zone.selectable).toBe(true)
    expect(zone.draggable).toBe(true)
    expect(zone.dragHandle).toBe('.zone-handle')
    // Still behind its children, or the backdrop covers the components.
    expect(zone.zIndex).toBe(ZONE_Z)
    expect(ZONE_Z).toBeLessThan(COMPONENT_Z)
  })

  it('leaves enough room between a zone and a component for zones to nest', () => {
    /* Not decoration: React Flow lifts a child above its parent by *adding* to the parent's
       z (`calculateChildXYZ`), so a zone one level down resolves to ZONE_Z + 1 and one two
       levels down to ZONE_Z + 2. With the two constants one apart -- which is what they were
       -- a sub-zone tied with the components and a sub-sub-zone beat them, and the losing
       card was not merely painted over but unclickable, because the z lands on the wrapper
       div React Flow hangs the hit target on.

       Four levels of headroom against a topology that nests two, so a customer's own zones
       drawn inside a sub-zone still cannot reach a component. */
    expect(COMPONENT_Z - ZONE_Z).toBeGreaterThanOrEqual(4)
  })

  it('preserves supplied positions so a refresh does not discard manual placement', () => {
    const existingPositions = { 'source:a': { x: 999, y: 777 } }
    const { nodes } = buildLayout(
      graph([node('source:a', 'source', 'connections'), node('source:b', 'source', 'connections')]),
      { existingPositions },
    )

    expect(nodes.find((n) => n.id === 'source:a').position).toEqual({ x: 999, y: 777 })
    // Nodes with no saved position still get a computed one.
    expect(nodes.find((n) => n.id === 'source:b').position.x).toBeGreaterThanOrEqual(0)
  })

  it('grows a zone to contain the positions restored into it', () => {
    /* `extent: 'parent'` clamps to the zone box, so a saved node beyond it would be
       yanked back inward on the first drag after reopening -- the diagram would
       survive the save and then quietly rearrange itself. */
    const { nodes } = buildLayout(
      graph([node('source:a', 'source', 'connections')]),
      { existingPositions: { 'source:a': { x: 1400, y: 620 } } },
    )

    const zone = nodes.find((n) => n.id === zoneNodeId('connections'))
    expect(zone.width).toBeGreaterThanOrEqual(1400 + NODE_WIDTH)
    expect(zone.height).toBeGreaterThanOrEqual(620 + NODE_HEIGHT)
  })

  it('grows only the zone the node belongs to', () => {
    const { nodes } = buildLayout(
      graph([node('source:a', 'source', 'connections'), node('trait:t', 'computed_trait', 'unify')]),
      { existingPositions: { 'source:a': { x: 1400, y: 0 } } },
    )

    const connections = nodes.find((n) => n.id === zoneNodeId('connections'))
    const unify = nodes.find((n) => n.id === zoneNodeId('unify'))
    expect(connections.width).toBeGreaterThan(unify.width)
    // And the taller Connections zone still pushes Unify down rather than overlapping it.
    expect(unify.position.y).toBeGreaterThanOrEqual(connections.position.y + connections.height)
  })

  it('spreads the server payload onto data so no field is silently dropped', () => {
    const { nodes } = buildLayout(
      graph([
        node('source:a', 'source', 'connections', {
          writeKeyMasked: '••••1234',
          docsUrl: 'https://docs',
          somethingNew: 'from a future API version',
        }),
      ]),
    )
    const data = nodes.find((n) => n.id === 'source:a').data

    expect(data.writeKeyMasked).toBe('••••1234')
    expect(data.somethingNew).toBe('from a future API version')
  })

  it('defaults nodes to bound and expanded', () => {
    const { nodes } = buildLayout(graph([node('source:a', 'source', 'connections')]))
    const data = nodes.find((n) => n.id === 'source:a').data
    expect(data.bound).toBe(true)
    expect(data.collapsed).toBe(false)
  })

  it('keeps an explicit bound:false for template placeholders', () => {
    const { nodes } = buildLayout(
      graph([node('ph:1', 'source', 'connections', { bound: false })]),
    )
    expect(nodes.find((n) => n.id === 'ph:1').data.bound).toBe(false)
  })

  /* This used to assert a fallback to Connections. A node with no zone is now a node in
     the working area outside every zone, and defaulting it into a product would move
     something the user parked on purpose. */
  it('leaves a node with no zone on the bare canvas', () => {
    const { nodes } = buildLayout({ zones: ZONES, nodes: [{ id: 'x', kind: 'source', name: 'x' }] })
    const loose = nodes.find((n) => n.id === 'x')
    expect(loose.parentId).toBeUndefined()
    expect(loose.data.zone).toBeNull()
  })

  /* The bug this pins: `bucket` only ever emitted nodes whose zone was a zone present in
     the document, so a node naming a deleted zone vanished from the layout -- and the
     next save made that permanent. */
  it('keeps a node whose zone is not in the document', () => {
    const { nodes } = buildLayout({
      zones: ZONES,
      nodes: [{ id: 'orphan', kind: 'source', name: 'x', zone: 'deleted-zone' }],
    })
    const orphan = nodes.find((n) => n.id === 'orphan')
    expect(orphan).toBeDefined()
    expect(orphan.parentId).toBeUndefined()
  })

  it('keeps a loose node where it was left', () => {
    const { nodes } = buildLayout({
      zones: ZONES,
      nodes: [{ id: 'x', kind: 'source', name: 'x', zone: null, position: { x: 640, y: 900 } }],
    })
    expect(nodes.find((n) => n.id === 'x').position).toEqual({ x: 640, y: 900 })
  })

  it('handles a completely empty graph', () => {
    const { nodes, edges } = buildLayout({})
    expect(nodes).toEqual([])
    expect(edges).toEqual([])
  })

  describe('minZoneSpan', () => {
    /* The empty canvas is a real starting point now -- someone with no token
       drags components straight onto seeded backdrops -- and a zone sized for its
       (zero) contents is a 264px box that fits one column. */
    it('gives an empty zone room for several components', () => {
      const withFloor = buildLayout(graph([]), { minZoneSpan: { columns: 4, rows: 2 } })
      const withoutFloor = buildLayout(graph([]))

      const width = (result, zone) => result.nodes.find((n) => n.id === zoneNodeId(zone)).width

      expect(width(withFloor, 'connections')).toBeGreaterThan(4 * NODE_WIDTH)
      expect(width(withFloor, 'connections')).toBeGreaterThan(width(withoutFloor, 'connections'))
      expect(withFloor.nodes.find((n) => n.id === zoneNodeId('unify')).height).toBeGreaterThan(
        2 * NODE_HEIGHT,
      )
    })

    it('is a floor, not a size: a full zone is still sized by its contents', () => {
      const many = Array.from({ length: 6 }, (_, index) =>
        node(`source:${index}`, 'source', 'connections'),
      )
      const floored = buildLayout(graph(many), { minZoneSpan: { columns: 4, rows: 2 } })
      const natural = buildLayout(graph(many))

      const zone = (result) => result.nodes.find((n) => n.id === zoneNodeId('connections'))
      expect(zone(floored).height).toBe(zone(natural).height)
    })

    it('does not apply to a zone that carries its own size', () => {
      /* The floor exists for a zone the layout sized. Folding it into an explicit
         size would silently refuse to let anyone make a region small. */
      const tiny = { ...ZONES[0], position: { x: 0, y: 0 }, width: 300, height: 120 }
      const { nodes } = buildLayout(
        { zones: [tiny], nodes: [], edges: [] },
        { minZoneSpan: { columns: 4, rows: 2 } },
      )
      expect(nodes[0].width).toBe(300)
      expect(nodes[0].height).toBe(120)
    })

    it('does not push zones apart when the floor does not apply', () => {
      /* Zones stack, so a taller Connections moves Unify down. A floor that
         changed spacing for a populated diagram would move every saved node's
         zone out from under it. */
      const many = Array.from({ length: 6 }, (_, index) =>
        node(`source:${index}`, 'source', 'connections'),
      )
      const y = (result, id) => result.nodes.find((n) => n.id === zoneNodeId(id)).position.y

      expect(y(buildLayout(graph(many), { minZoneSpan: { columns: 4, rows: 2 } }), 'unify')).toBe(
        y(buildLayout(graph(many)), 'unify'),
      )
    })
  })

  describe('stored and live zone geometry', () => {
    const custom = {
      id: 'custom:app',
      label: "Customer's app",
      order: 9,
      custom: true,
      position: { x: -400, y: 900 },
      width: 520,
      height: 240,
    }

    it('places a zone that carries its own geometry verbatim', () => {
      const { nodes } = buildLayout({ zones: [...ZONES, custom], nodes: [], edges: [] })
      const drawn = nodes.find((n) => n.id === zoneNodeId('custom:app'))

      expect(drawn.position).toEqual({ x: -400, y: 900 })
      expect(zoneSize(drawn)).toEqual({ width: 520, height: 240 })
      expect(drawn.data.custom).toBe(true)
    })

    it('keeps geometry out of data, where a stale copy could contradict the node', () => {
      const { nodes } = buildLayout({ zones: [custom], nodes: [], edges: [] })
      expect(nodes[0].data).not.toHaveProperty('width')
      expect(nodes[0].data).not.toHaveProperty('position')
    })

    it('lets live canvas geometry win over what the document stored', () => {
      /* The order that matters on a workspace refresh: /api/workspace/graph returns
         the three product zones with no geometry at all, so anything but
         live-first would snap a resized zone back to its computed size. */
      const { nodes } = buildLayout(
        { zones: [custom], nodes: [], edges: [] },
        { existingZones: { 'custom:app': { position: { x: 5, y: 6 }, width: 700, height: 300 } } },
      )

      expect(nodes[0].position).toEqual({ x: 5, y: 6 })
      expect(zoneSize(nodes[0])).toEqual({ width: 700, height: 300 })
    })

    it('still stacks the zones that have no geometry, clear of the placed one', () => {
      const placed = { ...ZONES[0], position: { x: 0, y: 0 }, width: 400, height: 600 }
      const { nodes } = buildLayout({ zones: [placed, ZONES[1]], nodes: [], edges: [] })
      const unify = nodes.find((n) => n.id === zoneNodeId('unify'))

      expect(unify.position.y).toBeGreaterThanOrEqual(600)
    })

    it('round-trips through captureZones', () => {
      const first = buildLayout({ zones: [...ZONES, custom], nodes: [], edges: [] })
      const resized = first.nodes.map((n) =>
        n.id === zoneNodeId('unify') ? { ...n, width: 999, height: 444 } : n,
      )
      const second = buildLayout(
        { zones: [...ZONES, custom], nodes: [], edges: [] },
        { existingZones: captureZones(resized) },
      )

      const unify = second.nodes.find((n) => n.id === zoneNodeId('unify'))
      expect(zoneSize(unify)).toEqual({ width: 999, height: 444 })
    })
  })

  describe('zoneDescriptor', () => {
    it('is the inverse of toZoneNode, minus the counted field', () => {
      const zone = {
        id: 'custom:warehouse',
        label: 'Snowflake',
        custom: true,
        color: '#0263e0',
        order: 4,
        position: { x: 100, y: 200 },
        width: 480,
        height: 220,
      }
      const [zoneNode] = buildLayout({ zones: [zone], nodes: [], edges: [] }).nodes

      expect(zoneDescriptor(zoneNode)).toEqual(zone)
    })
  })
})

describe('minZoneSize', () => {
  const child = (x, y, extra = {}) => ({
    id: `n${x}`,
    parentId: zoneNodeId('connections'),
    position: { x, y },
    ...extra,
  })

  it('has a floor for an empty zone, so it cannot be resized away entirely', () => {
    const { width, height } = minZoneSize(zoneNodeId('connections'), [])
    expect(width).toBeGreaterThan(NODE_WIDTH)
    expect(height).toBeGreaterThan(NODE_HEIGHT)
  })

  it('grows past the floor to cover the furthest child', () => {
    /* Without this, dragging a handle inward past a component would let
       `extent: 'parent'` yank it back -- the resize would silently move the
       diagram, and that rearrangement is what would get saved. */
    const { width, height } = minZoneSize(zoneNodeId('connections'), [child(900, 500)])
    expect(width).toBeGreaterThanOrEqual(900 + NODE_WIDTH)
    expect(height).toBeGreaterThanOrEqual(500 + NODE_HEIGHT)
  })

  it('measures each child rather than assuming the default size', () => {
    const measured = minZoneSize(zoneNodeId('connections'), [
      child(0, 0, { measured: { width: 800, height: 400 } }),
    ])
    expect(measured.width).toBeGreaterThanOrEqual(800)
    expect(measured.height).toBeGreaterThanOrEqual(400)
  })

  it('ignores components in other zones', () => {
    const other = { id: 'x', parentId: zoneNodeId('engage'), position: { x: 5000, y: 5000 } }
    expect(minZoneSize(zoneNodeId('connections'), [other])).toEqual(
      minZoneSize(zoneNodeId('connections'), []),
    )
  })
})

describe('toFlowEdge', () => {
  it('protects discovered edges from deletion but not hand-drawn ones', () => {
    /* An edge that came from the customer's workspace is a fact. Letting someone
       delete it would make the diagram silently disagree with reality. */
    expect(toFlowEdge({ id: 'e1', source: 'a', target: 'b', discovered: true }).deletable).toBe(
      false,
    )
    expect(toFlowEdge({ id: 'e2', source: 'a', target: 'b', discovered: false }).deletable).toBe(
      true,
    )
  })

  it('carries the pre/post phase through for the simulator', () => {
    const edge = toFlowEdge({ id: 'e', source: 'a', target: 'b', phase: 'post' })
    expect(edge.data.phase).toBe('post')
  })

  it('leaves arrowEnd unset rather than defaulting it in', () => {
    /* The default arrowhead is FlowEdge's own call at render time (`data.arrowEnd ?? true`),
       resolved live off the source component's colour -- not a fact this layer bakes in.
       So a plain edge carries no `arrowEnd` key at all, and a later change to that render-time
       default reaches every connector that never overrode it. */
    expect(toFlowEdge({ id: 'e', source: 'a', target: 'b' }).data).not.toHaveProperty('arrowEnd')
  })

  it('passes an explicit arrowEnd: false through, without inventing the other style fields', () => {
    const data = toFlowEdge({ id: 'e', source: 'a', target: 'b', arrowEnd: false }).data
    expect(data.arrowEnd).toBe(false)
    expect(data).not.toHaveProperty('arrowStart')
    expect(data).not.toHaveProperty('color')
    expect(data).not.toHaveProperty('strokeStyle')
  })

  it('carries color, strokeStyle and arrowStart through when the caller set them', () => {
    const data = toFlowEdge({
      id: 'e',
      source: 'a',
      target: 'b',
      color: '#ff0000',
      strokeStyle: 'dashed',
      arrowStart: true,
    }).data
    expect(data.color).toBe('#ff0000')
    expect(data.strokeStyle).toBe('dashed')
    expect(data.arrowStart).toBe(true)
  })

  it('does not persist styling fields that were never set', () => {
    /* `serializeEdge` writes an explicit field list, so an unstyled edge round-trips
       byte-identically. If any of these leaked in every saved diagram would read as
       dirty on open, and there is no top-level marker any more for the same reason:
       arrow colour is resolved live by FlowEdge, not stored. */
    const stored = serializeEdge(toFlowEdge({ id: 'e', source: 'a', target: 'b' }))
    expect(stored).not.toHaveProperty('markerEnd')
    expect(stored).not.toHaveProperty('color')
    expect(stored).not.toHaveProperty('strokeStyle')
    expect(stored).not.toHaveProperty('arrowStart')
    expect(stored).not.toHaveProperty('arrowEnd')
  })

  it('round-trips explicit styling through serializeEdge', () => {
    const stored = serializeEdge(
      toFlowEdge({
        id: 'e',
        source: 'a',
        target: 'b',
        color: '#00ff00',
        strokeStyle: 'dotted',
        arrowStart: true,
        arrowEnd: false,
      }),
    )
    expect(stored.color).toBe('#00ff00')
    expect(stored.strokeStyle).toBe('dotted')
    expect(stored.arrowStart).toBe(true)
    expect(stored.arrowEnd).toBe(false)
  })
})

describe('capturePositions', () => {
  it('snapshots component positions and skips zone backdrops', () => {
    const { nodes } = buildLayout(graph([node('source:a', 'source', 'connections')]))
    const positions = capturePositions(nodes)

    expect(Object.keys(positions)).toEqual(['source:a'])
    expect(positions['source:a']).toHaveProperty('x')
  })

  it('round-trips through buildLayout unchanged', () => {
    const first = buildLayout(
      graph([node('source:a', 'source', 'connections'), node('audience:b', 'audience', 'engage')]),
    )
    const moved = first.nodes.map((n) =>
      n.type === 'zone' ? n : { ...n, position: { x: 10, y: 20 } },
    )
    const second = buildLayout(
      graph([node('source:a', 'source', 'connections'), node('audience:b', 'audience', 'engage')]),
      { existingPositions: capturePositions(moved) },
    )

    for (const n of second.nodes.filter((x) => x.type === 'segmentNode')) {
      expect(n.position).toEqual({ x: 10, y: 20 })
    }
  })
})

describe('growZones', () => {
  /* Hand-built rather than through buildLayout: the point of these is a zone that is
     already too small for what it holds, which buildLayout by construction never
     produces. CHILD_MARGIN is 20 and is not exported, so the expectations read the
     margin off the arithmetic rather than restating the constant. */
  const zone = (id, extra = {}) => ({
    id: zoneNodeId(id),
    type: 'zone',
    position: { x: 0, y: 0 },
    width: MIN_ZONE_WIDTH,
    height: MIN_ZONE_HEIGHT,
    data: { id },
    ...extra,
  })
  const child = (id, parent, position) => ({
    id,
    type: 'segmentNode',
    parentId: zoneNodeId(parent),
    position,
    data: { id, zone: parent },
  })

  it('grows a zone to cover a child dragged past its edge', () => {
    const grown = growZones([zone('connections'), child('a', 'connections', { x: 900, y: 40 })])
    const { width } = zoneSize(grown.find((n) => n.id === zoneNodeId('connections')))
    expect(width).toBeGreaterThanOrEqual(900 + NODE_WIDTH)
  })

  it('never shrinks a zone whose contents moved inward', () => {
    /* A zone larger than it needs to be is a size the user chose by dragging a handle.
       Tightening it up on the next drag would undo that, and the two cases are
       indistinguishable after the fact. */
    const wide = zone('connections', { width: 1200, height: 800 })
    const grown = growZones([wide, child('a', 'connections', { x: 10, y: 10 })])
    expect(zoneSize(grown.find((n) => n.id === zoneNodeId('connections')))).toEqual({
      width: 1200,
      height: 800,
    })
  })

  it('grows a parent from a sub-zone that has itself just grown', () => {
    /* Depth-first, and this is what depends on it: Profiles has to be grown by its own
       child before Unify measures Profiles. A single pass over the array in declaration
       order would leave Unify a frame behind on every drag. */
    const grown = growZones([
      zone('unify'),
      zone('profiles', { parentId: zoneNodeId('unify'), position: { x: 20, y: 40 } }),
      child('t', 'profiles', { x: 600, y: 30 }),
    ])
    const profiles = zoneSize(grown.find((n) => n.id === zoneNodeId('profiles')))
    const unify = zoneSize(grown.find((n) => n.id === zoneNodeId('unify')))
    expect(profiles.width).toBeGreaterThanOrEqual(600 + NODE_WIDTH)
    expect(unify.width).toBeGreaterThanOrEqual(20 + profiles.width)
  })

  it('returns the same array when nothing has to change', () => {
    /* Identity, not equality. This runs from a node-change handler on every drag frame,
       and a fresh array is a re-render of every node on the canvas. */
    const nodes = [zone('connections', { width: 1200, height: 800 })]
    expect(growZones(nodes)).toBe(nodes)
  })

  it('does not hang on a parent cycle', () => {
    const a = zone('a', { parentId: zoneNodeId('b') })
    const b = zone('b', { parentId: zoneNodeId('a') })
    expect(() => growZones([a, b])).not.toThrow()
  })
})

describe('orderForFlow', () => {
  const zone = (id, parent = null, size = null) => ({
    id: zoneNodeId(id),
    type: 'zone',
    ...(parent ? { parentId: zoneNodeId(parent) } : {}),
    ...(size ? { width: size.width, height: size.height } : {}),
    data: { id, parent },
  })
  const child = (id, parent) => ({
    id,
    type: 'segmentNode',
    parentId: zoneNodeId(parent),
    data: { id, zone: parent },
  })
  const ids = (nodes) => orderForFlow(nodes).map((entry) => entry.id)

  /* The reported bug: drop a zone onto a canvas that already has components, drag one
     in, and the component -- still at its old index -- precedes the zone it is now
     inside. React Flow reads the array once, so it reports the parent as missing and
     draws the child's zone-local position as though it were absolute. */
  it('puts a zone before a component that was on the canvas first', () => {
    expect(ids([child('a', 'engage'), zone('engage')])).toEqual(['zone-engage', 'a'])
  })

  it('orders a nested zone after the zone it is in, however they were added', () => {
    const nodes = [zone('unify', 'segment'), zone('segment'), child('a', 'unify')]
    expect(ids(nodes)).toEqual(['zone-segment', 'zone-unify', 'a'])
  })

  it('leaves siblings of the same size in the order they were given', () => {
    /* Two overlapping hand-drawn zones of one size: with nothing to choose between them,
       reordering would change which is drawn on top, and that is a visible edit nobody
       asked for. */
    const box = { width: 600, height: 300 }
    const nodes = [
      zone('custom:zone:b', null, box),
      zone('custom:zone:a', null, box),
      child('a', 'custom:zone:b'),
    ]
    expect(ids(nodes)).toEqual(['zone-custom:zone:b', 'zone-custom:zone:a', 'a'])
  })

  it('paints a bigger sibling behind a smaller one, whenever it was added', () => {
    /* The arrangement rule: drag a large zone over a small one and the small one stays on
       top and stays clickable. Array order is paint order among nodes at one z, and every
       zone is at one z, so this sort *is* the rule -- there is nowhere else it lives.

       Both orderings asserted, because a sort that happened to leave the input alone would
       satisfy either one on its own. */
    const big = zone('custom:zone:big', null, { width: 1200, height: 800 })
    const small = zone('custom:zone:small', null, { width: 300, height: 200 })

    expect(ids([small, big])).toEqual(['zone-custom:zone:big', 'zone-custom:zone:small'])
    expect(ids([big, small])).toEqual(['zone-custom:zone:big', 'zone-custom:zone:small'])
  })

  it('sorts on the size the drag has already committed, not the one last measured', () => {
    /* A resize writes `width` and `measured` catches up a frame later. Reading `measured`
       first re-sorts the canvas one frame behind the pointer, which shows up as a zone that
       flickers in front of the one it is being dragged over. */
    const shrunk = { ...zone('custom:zone:a', null, { width: 200, height: 100 }), measured: { width: 1200, height: 800 } }
    const other = zone('custom:zone:b', null, { width: 600, height: 300 })
    expect(ids([shrunk, other])).toEqual(['zone-custom:zone:b', 'zone-custom:zone:a'])
  })

  it('does not sort an unmeasured component to the front as though it were tiny', () => {
    /* Area 0 would sort last, which is on top -- so a card React Flow has not measured yet
       would come forward over everything it overlaps for a frame. */
    const unmeasured = { id: 'a', type: 'segmentNode', data: { id: 'a' } }
    const small = zone('custom:zone:small', null, { width: 120, height: 40 })
    expect(ids([unmeasured, small])).toEqual(['a', 'zone-custom:zone:small'])
  })

  it('returns the same array when it is already in order', () => {
    /* Identity, not equality. This runs on every canvas render, and a fresh array each
       time is a new prop for React Flow to diff every node against. */
    const nodes = [zone('engage'), child('a', 'engage')]
    expect(orderForFlow(nodes)).toBe(nodes)
  })

  it('keeps a node whose parent is absent rather than reparenting it to the root', () => {
    /* Dropping the link would move the node: its position is parent-relative. A node in
       this state is a bug upstream of here, and hiding it is not this function's job. */
    const orphan = child('a', 'engage')
    expect(orderForFlow([orphan])).toEqual([orphan])
  })

  it('does not hang on a parent cycle', () => {
    const a = { id: 'a', parentId: 'b' }
    const b = { id: 'b', parentId: 'a' }
    expect(() => orderForFlow([a, b])).not.toThrow()
  })

  it('handles an empty canvas and a missing list', () => {
    expect(orderForFlow([])).toEqual([])
    expect(orderForFlow(undefined)).toEqual([])
  })
})

/*
 * A zone resize, and what it must not do.
 *
 * Every case here is a variation on one claim: the children do not move. That is a change of
 * behaviour rather than a detail -- `scaleZoneChildren` used to multiply each child's position
 * by the resize ratio, so tightening Segment rearranged everything inside it. See
 * `clampZoneResize`'s header for why that was the wrong trade.
 *
 * The other half is the floor. A zone stops at `minZoneSize`, which is what makes the handle
 * stop where it stopped instead of `growZones` snapping the zone back out a gesture later.
 */
describe('clampZoneResize', () => {
  const zone = (id, size, extra = {}) => ({
    id: zoneNodeId(id),
    type: 'zone',
    position: { x: 0, y: 0 },
    width: size.width,
    height: size.height,
    data: { id },
    ...extra,
  })
  const child = (id, parent, position, box = { width: NODE_WIDTH, height: NODE_HEIGHT }) => ({
    id,
    type: 'segmentNode',
    parentId: zoneNodeId(parent),
    position,
    data: { id, zone: parent, size: box },
  })

  it('honours a shrink that its contents leave room for', () => {
    const nodes = [zone('connections', { width: 1000, height: 500 }), child('a', 'connections', { x: 0, y: 0 })]
    /* The card needs 200 + 20 across and 60 + 20 down, so 600x300 is well clear. */
    expect(clampZoneResize(nodes, zoneNodeId('connections'), { x: 0, y: 0 }, { width: 600, height: 300 })).toEqual({
      width: 600,
      height: 300,
    })
  })

  it('does not move or resize a single child', () => {
    /* The whole complaint, in one assertion: the nodes array is not even returned, because
       there is nothing this function is entitled to change about it. */
    const nodes = [zone('connections', { width: 1000, height: 500 }), child('a', 'connections', { x: 400, y: 200 })]
    clampZoneResize(nodes, zoneNodeId('connections'), { x: 0, y: 0 }, { width: 500, height: 250 })
    expect(nodes[1].position).toEqual({ x: 400, y: 200 })
    expect(nodes[1].data.size).toEqual({ width: NODE_WIDTH, height: NODE_HEIGHT })
  })

  it('stops at the box its contents occupy', () => {
    const nodes = [zone('connections', { width: 1000, height: 500 }), child('a', 'connections', { x: 700, y: 300 })]
    /* 700 + 200 + CHILD_MARGIN across, 300 + 60 + CHILD_MARGIN down. The requested 300x200 is
       far inside that, so the floor is what comes back. */
    expect(clampZoneResize(nodes, zoneNodeId('connections'), { x: 0, y: 0 }, { width: 300, height: 200 })).toEqual(
      minZoneSize(zoneNodeId('connections'), nodes),
    )
  })

  it('leaves a nested zone at its own size, and is floored by it', () => {
    /* A sub-zone used to be scaled by its parent's ratio, which is how shrinking Segment
       shrank all six regions inside it. Now it is an obstacle instead: Unify cannot be
       dragged smaller than the box Profiles occupies. */
    const nodes = [
      zone('unify', { width: 1000, height: 600 }),
      zone('profiles', { width: 600, height: 400 }, {
        parentId: zoneNodeId('unify'),
        position: { x: 200, y: 100 },
      }),
    ]
    const clamped = clampZoneResize(nodes, zoneNodeId('unify'), { x: 0, y: 0 }, { width: 300, height: 200 })
    expect(clamped).toEqual({ width: 200 + 600 + 20, height: 100 + 400 + 20 })
    expect(zoneSize(nodes[1])).toEqual({ width: 600, height: 400 })
  })

  it('leaves growZones nothing to grow, so the handle stays where it stopped', () => {
    /* The reason the floor is the same number `growZones` measures. A zone clamped to
       anything larger would be pulled back by the next drag; anything smaller and the child
       would be drawn outside its own backdrop. */
    const nodes = [zone('connections', { width: 1000, height: 500 }), child('a', 'connections', { x: 700, y: 300 })]
    const clamped = clampZoneResize(nodes, zoneNodeId('connections'), { x: 0, y: 0 }, { width: 100, height: 100 })
    const pinned = nodes.map((n) => (n.type === 'zone' ? { ...n, ...clamped } : n))
    expect(growZones(pinned)).toBe(pinned)
  })

  it('floors an empty zone at the minimum a label needs', () => {
    const nodes = [zone('connections', { width: 1000, height: 500 })]
    expect(clampZoneResize(nodes, zoneNodeId('connections'), { x: 0, y: 0 }, { width: 10, height: 10 })).toEqual({
      width: MIN_ZONE_WIDTH,
      height: MIN_ZONE_HEIGHT,
    })
  })

  it('passes a growth straight through', () => {
    const nodes = [zone('connections', { width: 1000, height: 500 }), child('a', 'connections', { x: 0, y: 0 })]
    expect(clampZoneResize(nodes, zoneNodeId('connections'), { x: 0, y: 0 }, { width: 2000, height: 900 })).toEqual({
      width: 2000,
      height: 900,
    })
  })

  describe('a near edge, which moves the origin as well as the size', () => {
    /*
     * A top or left handle resizes *and* moves: React Flow emits a position change alongside the
     * dimensions one and shifts the children the opposite way so they hold still in absolute space.
     * Three things can go wrong here and all three did, so all three are pinned.
     *
     * The invariant to read every case against is that the edge *nobody is dragging* does not move.
     */
    const nodes = (childAt) => [
      {
        id: zoneNodeId('connections'),
        type: 'zone',
        position: { x: 100, y: 100 },
        width: 600,
        height: 300,
        data: { id: 'connections' },
      },
      child('a', 'connections', childAt),
    ]
    const clamp = (list, to) => clampZoneResize(list, zoneNodeId('connections'), { x: 100, y: 100 }, to)

    it('moves the origin exactly as asked when there is room', () => {
      /* Left edge dragged 60px right. The child is at local 200, so nothing is in the way. */
      const out = clamp(nodes({ x: 200, y: 20 }), {
        width: 540,
        height: 300,
        position: { x: 160, y: 100 },
      })
      expect(out).toEqual({ width: 540, height: 300, position: { x: 160, y: 100 } })
    })

    it('holds the far edge still when the floor refuses part of the shrink', () => {
      /* Dragged to 200 wide; the child's far edge floors it at 520. The origin gives back the
         difference so the right edge stays where it was rather than the zone growing rightward. */
      const list = nodes({ x: 300, y: 20 })
      const out = clamp(list, { width: 200, height: 300, position: { x: 500, y: 100 } })
      expect(out.width).toBe(minZoneSize(zoneNodeId('connections'), list).width)
      expect(out.position.x + out.width).toBe(700)
    })

    it('stops before it pushes the nearest child out the near side', () => {
      /*
       * The case `minZoneSize` cannot see. It measures far edges (`position + extent`), so a child
       * at local x=20 is invisible to it -- and React Flow shifts children by the origin's delta,
       * so dragging the left edge 140px right would leave that child at -120: drawn outside a box
       * it is still a child of. `growZones` only ever grows down and right, so nothing recovers it.
       */
      const out = clamp(nodes({ x: 20, y: 20 }), {
        width: 460,
        height: 300,
        position: { x: 240, y: 100 },
      })
      /* The child sits exactly CHILD_MARGIN from the border, so the edge may not move at all. */
      expect(out.position.x).toBe(100)
      expect(out.width).toBe(600)
    })

    it('leaves the other axis alone on a corner handle', () => {
      /*
       * A corner moves the origin on one axis only -- a bottom-left drag moves x and leaves y --
       * so "this change carries a position, therefore both edges moved" is wrong for four of the
       * eight handles. Giving back on the still axis jumped the zone upward by the whole
       * shortfall: y went to -30 for a drag that never touched the top edge.
       */
      const list = nodes({ x: 300, y: 300 })
      const out = clampZoneResize(list, zoneNodeId('connections'), { x: 100, y: 100 }, {
        width: 400,
        height: 250,
        position: { x: 300, y: 100 },
      })
      expect(out.position.y).toBe(100)
      expect(out.height).toBe(minZoneSize(zoneNodeId('connections'), list).height)
    })

    it('passes a growth through on both axes', () => {
      const out = clamp(nodes({ x: 20, y: 20 }), {
        width: 900,
        height: 500,
        position: { x: -200, y: -100 },
      })
      expect(out).toEqual({ width: 900, height: 500, position: { x: -200, y: -100 } })
    })
  })

  it('is not what a measurement change should reach', () => {
    /*
     * Not a property of this function -- it cannot tell who called it -- but the note belongs beside
     * it, because the caller getting this wrong is the expensive mistake and it has already happened
     * once.
     *
     * React Flow emits a `dimensions` change for every *measurement*: once per node on mount, and
     * again whenever the DOM reports a new box. Those report the zone in **screen** pixels, so
     * feeding one to the clamp writes the zone's size at the current zoom into the document. The
     * shipped template opened at 2035 wide and was immediately written down to 1914 -- its measured
     * width at 0.19 zoom -- which looks like a layout bug and is a unit error.
     *
     * `handleNodesChange` filters on `change.setAttributes`, which only a resize handle sets. The
     * assertion here is the arithmetic that makes the filter necessary: handed a smaller box, this
     * function faithfully returns a smaller zone, which is exactly right for a drag and exactly
     * wrong for a measurement.
     */
    const nodes = [zone('connections', { width: 2035, height: 1313 }), child('a', 'connections', { x: 0, y: 0 })]
    const measured = { width: 394, height: 254 } // 2035x1313 at 0.19 zoom
    expect(clampZoneResize(nodes, zoneNodeId('connections'), { x: 0, y: 0 }, measured).width).toBeLessThan(2035)
  })

  it('tolerates a missing node list and a sizeless request', () => {
    /* Called from a change handler on every frame of a drag, so it fails soft: the minimum a
       zone is allowed to be, rather than NaN in a width React Flow then renders. */
    expect(clampZoneResize(undefined, zoneNodeId('connections'), { x: 0, y: 0 }, {})).toEqual({
      width: MIN_ZONE_WIDTH,
      height: MIN_ZONE_HEIGHT,
    })
  })
})

/*
 * Component size. Two things are pinned here and neither is obvious from reading the
 * code: that the size lives under `data.size` and not `data.width` (serialize.js deletes
 * the latter, so storing it there loses every resize on save), and that an *absent* size
 * stays absent rather than being filled in with the default -- a card with a height
 * written into it can no longer grow with its own contents.
 */
describe('componentSize', () => {
  it('reads a raw document payload', () => {
    expect(componentSize({ id: 'a', size: { width: 320, height: 90 } })).toEqual({
      width: 320,
      height: 90,
    })
  })

  it('reads a React Flow node, so buildLayout can use it on either side of toFlowNode', () => {
    expect(componentSize({ id: 'a', data: { size: { width: 320, height: 90 } } })).toEqual({
      width: 320,
      height: 90,
    })
  })

  it('is nulls for a node nobody has resized, not the defaults', () => {
    expect(componentSize({ id: 'a' })).toEqual({ width: null, height: null })
    expect(componentSize(null)).toEqual({ width: null, height: null })
  })

  it('reports one axis when only one was chosen', () => {
    expect(componentSize({ size: { width: 320 } })).toEqual({ width: 320, height: null })
  })
})

describe('toFlowNode sizing', () => {
  it('gives React Flow explicit dimensions for a resized component', () => {
    const flow = toFlowNode(node('a', 'source', 'connections', { size: { width: 320, height: 90 } }), 'connections', { x: 0, y: 0 })
    expect(flow.width).toBe(320)
    expect(flow.height).toBe(90)
    expect(flow.data.size).toEqual({ width: 320, height: 90 })
  })

  it('leaves width and height off a component nobody has resized', () => {
    const flow = toFlowNode(node('a', 'source', 'connections'), 'connections', { x: 0, y: 0 })
    /* Not `toBeUndefined`: React Flow prefers a top-level width over everything else, so
       even a `width: undefined` key is safe but a defaulted one would freeze the card at
       NODE_WIDTH forever -- and `measured` would then agree with it. */
    expect('width' in flow).toBe(false)
    expect('height' in flow).toBe(false)
  })

  it('carries one axis alone', () => {
    const flow = toFlowNode(node('a', 'source', 'connections', { size: { width: 320 } }), 'connections', { x: 0, y: 0 })
    expect(flow.width).toBe(320)
    expect('height' in flow).toBe(false)
  })

  it('puts a component above every zone, wherever it is', () => {
    /* Including one on bare canvas: the working area outside the zones overlaps them once a
       zone is dragged across it, and a card there at a zone's own z would disappear under
       the backdrop with no way to click it back out. */
    expect(toFlowNode(node('a', 'source', 'connections'), 'connections', { x: 0, y: 0 }).zIndex).toBe(
      COMPONENT_Z,
    )
    expect(toFlowNode(node('a', 'source', null), null, { x: 0, y: 0 }).zIndex).toBe(COMPONENT_Z)
  })
})

describe('minZoneSize with resized components', () => {
  const child = (extra) => ({
    id: 'n',
    parentId: zoneNodeId('connections'),
    position: { x: 0, y: 0 },
    ...extra,
  })

  it('covers a component that was dragged wider', () => {
    const { width, height } = minZoneSize(zoneNodeId('connections'), [
      child({ data: { size: { width: 900, height: 400 } } }),
    ])
    expect(width).toBeGreaterThanOrEqual(900)
    expect(height).toBeGreaterThanOrEqual(400)
  })

  it('prefers the chosen size over a stale measurement', () => {
    /* The frame after a resize, `measured` still describes the old box. Reading it first
       would leave the zone one gesture behind the card it has to contain. */
    const { width } = minZoneSize(zoneNodeId('connections'), [
      child({ data: { size: { width: 900 } }, measured: { width: 200, height: 60 } }),
    ])
    expect(width).toBeGreaterThanOrEqual(900)
  })

  it('still falls back to the measurement on the axis that was not chosen', () => {
    const { height } = minZoneSize(zoneNodeId('connections'), [
      child({ data: { size: { width: 900 } }, measured: { width: 200, height: 400 } }),
    ])
    expect(height).toBeGreaterThanOrEqual(400)
  })
})

describe('buildLayout with resized components', () => {
  it('grows a zone to cover a restored position plus the resized card at it', () => {
    const built = buildLayout(graph([node('a', 'source', 'connections', { size: { width: 600, height: 200 } })]), {
      existingPositions: { a: { x: 400, y: 300 } },
    })
    const zone = built.nodes.find((entry) => entry.id === zoneNodeId('connections'))
    expect(zone.width).toBeGreaterThanOrEqual(400 + 600)
    expect(zone.height).toBeGreaterThanOrEqual(300 + 200)
  })
})

describe('droppedZoneSize', () => {
  it('gives Segment the full span, because it has to contain the others', () => {
    expect(droppedZoneSize('segment').width).toBe(4 * NODE_WIDTH + 3 * 90 + 64)
  })

  it('gives every other zone a quarter of that width', () => {
    const quarter = droppedZoneSize('unify')
    expect(quarter.width).toBe(Math.round(droppedZoneSize('segment').width / 4))
  })

  it('treats a custom zone like any other non-Segment zone', () => {
    /* Its id is minted at drop time (`custom:zone:<uuid>`), so this is the case a lookup
       table keyed by the known zone ids would silently miss. */
    expect(droppedZoneSize('custom:zone:9f2a1c04').width).toBe(droppedZoneSize('unify').width)
  })

  it('never drops below the width a zone needs for its own label', () => {
    expect(droppedZoneSize('unify').width).toBeGreaterThanOrEqual(MIN_ZONE_WIDTH)
  })

  it('leaves the height alone', () => {
    /* A quarter-height zone has no room for a component under its own label, and it was
       the width that was asked about. */
    expect(droppedZoneSize('unify').height).toBe(droppedZoneSize('segment').height)
    expect(droppedZoneSize('unify').height).toBeGreaterThanOrEqual(MIN_ZONE_HEIGHT)
  })
})

/*
 * Which renderer a node gets.
 *
 * Decided from the `kind`, and that is the point worth a test: React Flow's `type` is not stored
 * (serialize.js strips it), so if this were driven by anything else a shape would come back from a
 * save as a labelled card with a name where its outline used to be.
 */
describe('the renderer a kind asks for', () => {
  const at = { x: 0, y: 0 }

  it('draws a shape with the shape renderer', () => {
    expect(toFlowNode({ id: 's', kind: 'shape', shape: 'star' }, null, at).type).toBe('shape')
  })

  it('draws a table with the table renderer', () => {
    expect(toFlowNode({ id: 't', kind: 'table', table: newTable() }, null, at).type).toBe('table')
  })

  it('draws everything else as a card', () => {
    expect(toFlowNode({ id: 'a', kind: 'source' }, null, at).type).toBe('segmentNode')
    /* Including a kind this build has never heard of -- a document from a newer version draws as a
       card with whatever fields it carries, rather than as nothing. */
    expect(toFlowNode({ id: 'b', kind: 'quantum_destination' }, null, at).type).toBe('segmentNode')
  })

  it('keeps a table’s grid through the node build', () => {
    const built = toFlowNode({ id: 't', kind: 'table', table: newTable({ rows: 2, columns: 2 }) }, null, at)
    expect(built.data.table.columns).toHaveLength(2)
    expect(built.data.table.cells).toHaveLength(2)
  })
})


/*
 * Which layer a connector is painted on.
 *
 * The bug this exists for: a connector had no z at all, so React Flow derived one as
 * `edge.zIndex + max(z of each endpoint that has a parent)`. An edge between two components inside a
 * zone got 10 and looked fine; an edge between two components on the bare canvas got 0 -- the same
 * layer as the zone backdrops, whose fill is a solid hex -- and was painted over. Clicking an endpoint
 * lifted it and it reappeared, which read as a rendering glitch rather than a layer. The canvas now
 * runs `zIndexMode="manual"` so nothing is derived, and this is the whole scheme for edges.
 */
describe('edgeZFor', () => {
  it('puts a connector in the component band, clear of every zone', () => {
    expect(edgeZFor({ id: 'e1' })).toBe(COMPONENT_Z)
    expect(edgeZFor({ id: 'e1' })).toBeGreaterThan(ZONE_Z)
  })

  it('does not depend on anything about the endpoints', () => {
    /* The property the old behaviour lacked. Two edges are on the same layer whether their ends sit
       inside a zone or on the bare canvas, which is what stops one of them vanishing. */
    expect(edgeZFor({ id: 'inside' })).toBe(edgeZFor({ id: 'outside' }))
  })

  it('lifts the selected connector clear of the components', () => {
    /* Load-bearing, not cosmetic: an edge's reconnect anchors sit over the very components it
       attaches to, and under their connection handles -- which take the pointer and start drawing a
       new connection instead of moving the existing end. React Flow granted this lift itself until
       manual mode turned that off. */
    const lifted = edgeZFor({ id: 'e1', selected: true })
    expect(lifted).toBe(COMPONENT_Z + SELECTED_EDGE_LIFT)
    expect(lifted).toBeGreaterThan(COMPONENT_Z)
  })

  it('treats a missing edge as the plain band rather than throwing', () => {
    expect(edgeZFor(null)).toBe(COMPONENT_Z)
  })

  it('keeps the endpoint grips above a selected connector', () => {
    /* The grips and the edges' svgs share one stacking context. Lifting the selected edge above its
       own grips made its hit-stroke swallow every press on an end ring or a bend handle. */
    expect(EDGE_HANDLE_Z).toBeGreaterThan(edgeZFor({ id: 'e1', selected: true }))
  })
})

describe('growZonesAndPush', () => {
  const zoneAt = (id, x, y, width, height, parent) => ({
    id: zoneNodeId(id),
    type: 'zone',
    position: { x, y },
    width,
    height,
    data: { id },
    ...(parent ? { parentId: zoneNodeId(parent) } : {}),
  })
  const part = (id, parent, x, y) => ({
    id,
    type: 'segmentNode',
    parentId: zoneNodeId(parent),
    position: { x, y },
    data: { id, zone: parent },
  })
  const by = (nodes, id) => nodes.find((node) => node.id === id)

  /* Segment holds Connections (above) and Warehouse (20px below it); Connections holds Destinations. */
  const diagram = (dropY) => [
    zoneAt('segment', 0, 0, 800, 700),
    zoneAt('connections', 20, 20, 700, 300, 'segment'),
    zoneAt('destinations', 20, 20, 400, 240, 'connections'),
    zoneAt('warehouse', 20, 340, 700, 200, 'segment'),
    part('inside-warehouse', 'warehouse', 30, 50),
    part('dest', 'destinations', 20, 40),
    part('dropped', 'destinations', 20, dropY),
  ]

  it('leaves everything alone when the component fits', () => {
    const nodes = diagram(120)
    expect(growZonesAndPush(nodes)).toBe(nodes)
  })

  it('grows the zone and its parents, and moves the zone below by the growth', () => {
    const before = diagram(120)
    const after = growZonesAndPush(diagram(400))
    const grew = zoneSize(by(after, zoneNodeId('destinations'))).height - zoneSize(by(before, zoneNodeId('destinations'))).height
    expect(grew).toBeGreaterThan(0)

    /* The parent grows to cover it (by less than the child did: it had room to spare). */
    const destinations = by(after, zoneNodeId('destinations'))
    expect(zoneSize(by(after, zoneNodeId('connections'))).height).toBeGreaterThanOrEqual(
      destinations.position.y + zoneSize(destinations).height,
    )

    /* The gap between Connections and Warehouse is what it was: 20px. */
    const connections = by(after, zoneNodeId('connections'))
    const warehouse = by(after, zoneNodeId('warehouse'))
    expect(warehouse.position.y - (connections.position.y + zoneSize(connections).height)).toBe(20)
    expect(warehouse.position.y).toBeGreaterThan(340)

    /* What was inside Warehouse comes with it, unchanged relative to it, and Segment still covers it. */
    expect(by(after, 'inside-warehouse').position).toEqual({ x: 30, y: 50 })
    const segment = by(after, zoneNodeId('segment'))
    expect(zoneSize(segment).height).toBeGreaterThanOrEqual(warehouse.position.y + zoneSize(warehouse).height)
  })

  it('still moves a neighbour that already tucks slightly under the growing zone', () => {
    const nodes = diagram(400).map((node) =>
      node.id === zoneNodeId('warehouse') ? { ...node, position: { x: 20, y: 200 } } : node,
    )
    const after = growZonesAndPush(nodes)
    expect(by(after, zoneNodeId('warehouse')).position.y).toBeGreaterThan(200)
  })

  it('does not move siblings beside the zone, only those past its growing edge', () => {
    const nodes = [...diagram(400), zoneAt('sources', 440, 20, 200, 240, 'connections')]
    const after = growZonesAndPush(nodes)
    expect(by(after, zoneNodeId('sources')).position).toEqual({ x: 440, y: 20 })
  })

  it('moves a sibling to the right by the width it grew', () => {
    const nodes = [
      zoneAt('segment', 0, 0, 900, 400),
      zoneAt('a', 20, 20, 300, 200, 'segment'),
      zoneAt('b', 340, 20, 200, 200, 'segment'),
      part('wide', 'a', 200, 20),
    ]
    const after = growZonesAndPush(nodes)
    const a = by(after, zoneNodeId('a'))
    const b = by(after, zoneNodeId('b'))
    expect(b.position.x - (a.position.x + zoneSize(a).width)).toBe(20)
  })
})

describe('makeRoomForMovedZones', () => {
  const zoneAt = (id, x, y, width, height, parent) => ({
    id: zoneNodeId(id),
    type: 'zone',
    position: { x, y },
    width,
    height,
    data: { id },
    ...(parent ? { parentId: zoneNodeId(parent) } : {}),
  })
  const by = (nodes, id) => nodes.find((node) => node.id === zoneNodeId(id))

  /* Segment holds Unify and Engage side by side, and Warehouse above them. */
  const diagram = (warehouseY) => [
    zoneAt('segment', 0, 0, 1000, 1000),
    zoneAt('warehouse', 20, warehouseY, 960, 150, 'segment'),
    zoneAt('unify', 20, 300, 450, 400, 'segment'),
    zoneAt('engage', 500, 300, 450, 400, 'segment'),
    zoneAt('below', 20, 720, 450, 100, 'segment'),
  ]

  it('does nothing when the moved zone lands on nothing', () => {
    const nodes = diagram(100)
    expect(makeRoomForMovedZones(nodes, [zoneNodeId('warehouse')])).toBe(nodes)
  })

  it('pushes the zones it lands on down, together, with a margin', () => {
    const after = makeRoomForMovedZones(diagram(250), [zoneNodeId('warehouse')])
    const warehouse = by(after, 'warehouse')
    const unify = by(after, 'unify')
    const engage = by(after, 'engage')
    /* Clear of Warehouse, by the margin. */
    expect(unify.position.y - (warehouse.position.y + 150)).toBe(20)
    /* A row stays a row. */
    expect(engage.position.y).toBe(unify.position.y)
    /* And what was beneath them goes down by the same amount. */
    expect(by(after, 'below').position.y - unify.position.y).toBe(720 - 300)
    /* The parent grows to cover them. */
    const segment = by(after, 'segment')
    expect(zoneSize(segment).height).toBeGreaterThanOrEqual(by(after, 'below').position.y + 100)
  })

  it('pushes sideways when that is the least overlap', () => {
    const nodes = [zoneAt('segment', 0, 0, 1200, 600), zoneAt('a', 20, 20, 300, 300, 'segment'), zoneAt('b', 300, 20, 300, 300, 'segment')]
    const after = makeRoomForMovedZones(nodes, [zoneNodeId('a')])
    expect(by(after, 'b').position.x - (by(after, 'a').position.x + 300)).toBe(20)
    expect(by(after, 'b').position.y).toBe(20)
  })
})
