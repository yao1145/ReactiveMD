import { LAYER_GAP, NODE_GAP, rememberLayout } from './layout-options';

/* Layered diagram geometry.

   ELK is asynchronous, while visuals are rendered synchronously on the server
   and on first client paint. A deterministic synchronous layout therefore
   provides the initial geometry; once mounted, the component swaps in the ELK
   result. Both results share this module's shape so rendering, bounds and
   label placement stay identical. */

export type DiagramDirection = 'right' | 'down';

export interface DiagramLayoutNodeInput {
  id: string;
  width: number;
  height: number;
}

export interface DiagramLayoutEdgeInput {
  id: string;
  from: string;
  to: string;
  label?: string;
  labelWidth?: number;
  labelHeight?: number;
}

export interface DiagramLayoutInput {
  direction: DiagramDirection;
  nodes: DiagramLayoutNodeInput[];
  edges: DiagramLayoutEdgeInput[];
}

export interface DiagramPoint {
  x: number;
  y: number;
}

export interface DiagramEdgeSection {
  startPoint: DiagramPoint;
  endPoint: DiagramPoint;
  bendPoints: DiagramPoint[];
  /** ELK spline points are cubic controls, not polyline vertices. */
  cubic?: boolean;
}

/** Round routed corners without moving ports or leaving the routing corridor. */
export function diagramEdgePath(sections: DiagramEdgeSection[], radius = 8): string {
  return sections.map(section => {
    if (section.cubic) {
      const controls = [...section.bendPoints, section.endPoint];
      if (section.bendPoints.length > 0 && controls.length % 3 === 0) {
        // Keep repeated controls: they determine tangents at segment joins.
        return `M ${section.startPoint.x} ${section.startPoint.y} C ${controls
          .map(point => `${point.x} ${point.y}`).join(' ')}`;
      }
    }
    const points = [section.startPoint, ...section.bendPoints, section.endPoint]
      .filter((point, index, all) => index === 0 ||
        point.x !== all[index - 1].x || point.y !== all[index - 1].y);
    if (points.length < 2) return '';
    const commands = [`M ${points[0].x} ${points[0].y}`];
    for (let index = 1; index < points.length - 1; index += 1) {
      const previous = points[index - 1];
      const corner = points[index];
      const next = points[index + 1];
      const incoming = Math.hypot(corner.x - previous.x, corner.y - previous.y);
      const outgoing = Math.hypot(next.x - corner.x, next.y - corner.y);
      const trim = Math.min(Math.max(0, radius), incoming / 2, outgoing / 2);
      const cross = (corner.x - previous.x) * (next.y - corner.y) -
        (corner.y - previous.y) * (next.x - corner.x);
      if (trim === 0 || cross === 0) {
        commands.push(`L ${corner.x} ${corner.y}`);
        continue;
      }
      const enterX = corner.x + (previous.x - corner.x) * trim / incoming;
      const enterY = corner.y + (previous.y - corner.y) * trim / incoming;
      const exitX = corner.x + (next.x - corner.x) * trim / outgoing;
      const exitY = corner.y + (next.y - corner.y) * trim / outgoing;
      commands.push(`L ${enterX} ${enterY} Q ${corner.x} ${corner.y} ${exitX} ${exitY}`);
    }
    const end = points[points.length - 1];
    commands.push(`L ${end.x} ${end.y}`);
    return commands.join(' ');
  }).join(' ');
}

export interface DiagramLabelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiagramEdgeLayout {
  sections: DiagramEdgeSection[];
  label?: DiagramLabelRect;
}

export interface DiagramNodeLayout {
  /** Node centre, matching the SVG translate used for node cards. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiagramLayoutResult {
  width: number;
  height: number;
  nodes: Map<string, DiagramNodeLayout>;
  edges: Map<string, DiagramEdgeLayout>;
  source: 'elk' | 'fallback';
}

/** Internal geometry has no solver status. Only the public async API reports ELK vs fallback. */
export type DiagramGeometry = Omit<DiagramLayoutResult, 'source'>;

const LAYOUT_MARGIN = 22;
const LOOP_OFFSET = 28;
const BACK_ROUTE_OFFSET = 26;

/* ------------------------------------------------------------------ */
/* Stable input key and async cache                                    */
/* ------------------------------------------------------------------ */

/** Every value that can change geometry; selection, tone and body do not. */
export function diagramLayoutKey(input: DiagramLayoutInput): string {
  return JSON.stringify([
    input.direction,
    input.nodes.map((node) => [node.id, node.width, node.height]),
    input.edges.map((edge) => [
      edge.id,
      edge.from,
      edge.to,
      edge.labelWidth ?? 0,
      edge.labelHeight ?? 0,
    ]),
  ]);
}

const layoutCache = new Map<string, Promise<DiagramLayoutResult>>();

/**
 * Resolves the layered layout. Failures (including an unsupported runtime)
 * degrade to the synchronous fallback instead of breaking the diagram.
 */
export function layoutDiagram(input: DiagramLayoutInput): Promise<DiagramLayoutResult> {
  const key = diagramLayoutKey(input);
  const cached = layoutCache.get(key);
  if (cached) return cached;
  // The converter itself is lazy. Pin the request to the geometry used by
  // its cache key even if a caller reuses mutable arrays while ELK loads.
  const snapshot = {
    direction: input.direction,
    nodes: input.nodes.map(node => ({ ...node })),
    edges: input.edges.map(edge => ({ ...edge })),
  };
  const pending = import('./elk-layout')
    .then(({ runElk }) => runElk(snapshot))
    .then(layout => ({ ...finalizeLayout(snapshot, layout), source: 'elk' as const }))
    .catch(() => createDiagramLayoutFallback(snapshot));
  return rememberLayout(layoutCache, key, pending);
}

/* ------------------------------------------------------------------ */
/* Synchronous fallback                                                */
/* ------------------------------------------------------------------ */

/**
 * Deterministic layered layout used before ELK resolves (SSR, static export
 * and first paint). Cycle-closing edges found by a declaration-order DFS are
 * ignored for layering and routed outside the node band.
 */
export function createDiagramLayoutFallback(input: DiagramLayoutInput): DiagramLayoutResult {
  const outgoing = new Map<string, DiagramLayoutEdgeInput[]>(
    input.nodes.map((node) => [node.id, []]),
  );
  for (const edge of input.edges) {
    if (edge.from === edge.to) continue;
    outgoing.get(edge.from)?.push(edge);
  }

  const state = new Map<string, 'visiting' | 'done'>();
  const backPairs = new Set<string>();
  const forwardPairs: { from: string; to: string }[] = [];
  const seenForward = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 'visiting');
    for (const edge of outgoing.get(id) ?? []) {
      if (state.get(edge.to) === 'visiting') {
        backPairs.add(`${edge.from}\u0000${edge.to}`);
        continue;
      }
      const pair = `${edge.from}\u0000${edge.to}`;
      if (!seenForward.has(pair)) {
        seenForward.add(pair);
        forwardPairs.push({ from: edge.from, to: edge.to });
      }
      if (!state.has(edge.to)) visit(edge.to);
    }
    state.set(id, 'done');
  };
  for (const node of input.nodes) {
    if (!state.has(node.id)) visit(node.id);
  }

  const next = new Map<string, string[]>(input.nodes.map((node) => [node.id, []]));
  const indegree = new Map<string, number>(input.nodes.map((node) => [node.id, 0]));
  for (const pair of forwardPairs) {
    if (backPairs.has(`${pair.from}\u0000${pair.to}`)) continue;
    next.get(pair.from)?.push(pair.to);
    indegree.set(pair.to, (indegree.get(pair.to) ?? 0) + 1);
  }

  const layer = new Map<string, number>(input.nodes.map((node) => [node.id, 0]));
  const queue = input.nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const id = queue[cursor];
    for (const target of next.get(id) ?? []) {
      layer.set(target, Math.max(layer.get(target) ?? 0, (layer.get(id) ?? 0) + 1));
      indegree.set(target, (indegree.get(target) ?? 1) - 1);
      if (indegree.get(target) === 0) queue.push(target);
    }
  }

  const layerCount = Math.max(0, ...layer.values()) + 1;
  const groups: string[][] = Array.from({ length: layerCount }, () => []);
  for (const node of input.nodes) groups[layer.get(node.id) ?? 0].push(node.id);
  const populated = groups.filter((group) => group.length > 0);

  const sizes = new Map(input.nodes.map((node) => [node.id, node]));
  const widestLabel = input.edges.reduce(
    (widest, edge) =>
      input.direction === 'right'
        ? Math.max(widest, edge.labelWidth ?? 0)
        : Math.max(widest, edge.labelHeight ?? 0),
    0,
  );
  const primaryGap = Math.max(LAYER_GAP, widestLabel + 28);
  const layerWidths = populated.map((group) =>
    Math.max(...group.map((id) => input.direction === 'right'
      ? sizes.get(id)?.width ?? 0
      : sizes.get(id)?.height ?? 0)),
  );
  const slotSizes = populated.map(
    (group) =>
      group.reduce(
        (sum, id) =>
          sum +
          (input.direction === 'right'
            ? sizes.get(id)?.height ?? 0
            : sizes.get(id)?.width ?? 0),
        0,
      ) +
      Math.max(0, group.length - 1) * NODE_GAP,
  );

  const nodes = new Map<string, DiagramNodeLayout>();
  let cursor = 0;
  populated.forEach((group, layerIndex) => {
    let cross = -slotSizes[layerIndex] / 2;
    for (const id of group) {
      const size = sizes.get(id)!;
      const crossSize = input.direction === 'right' ? size.height : size.width;
      const primary = cursor + layerWidths[layerIndex] / 2;
      const centre = cross + crossSize / 2;
      nodes.set(
        id,
        input.direction === 'right'
          ? { x: primary, y: centre, width: size.width, height: size.height }
          : { x: centre, y: primary, width: size.width, height: size.height },
      );
      cross += crossSize + NODE_GAP;
    }
    cursor += layerWidths[layerIndex] + primaryGap;
  });

  return {
    ...finalizeLayout(input, { width: 0, height: 0, nodes, edges: new Map() }),
    source: 'fallback',
  };
}

/* ------------------------------------------------------------------ */
/* Shared routing, label placement and bounds                          */
/* ------------------------------------------------------------------ */

interface EdgeRoute {
  sections: DiagramEdgeSection[];
  labelAnchor: DiagramPoint;
}

/** Takes ownership of fresh maps and points; never pass cached ELK objects. */
export function finalizeLayout(
  input: DiagramLayoutInput,
  layout: DiagramGeometry,
): DiagramGeometry {
  const { nodes, edges } = layout;
  let outer: number | undefined;

  for (const edge of input.edges) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;
    const current = edges.get(edge.id);
    if (current?.sections.length) continue;
    outer ??= outerExtent(nodes, input.direction);
    const { sections, labelAnchor } = routeEdge(input.direction, from, to, edge.from === edge.to, outer,
      edge.labelWidth ?? 0, edge.labelHeight ?? 0);
    const label = current?.label ?? (edge.labelWidth && edge.labelHeight ? {
      x: labelAnchor.x - edge.labelWidth / 2, y: labelAnchor.y - edge.labelHeight / 2,
      width: edge.labelWidth, height: edge.labelHeight,
    } : undefined);
    edges.set(edge.id, { sections, label });
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const include = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const node of nodes.values()) {
    include(node.x - node.width / 2, node.y - node.height / 2);
    include(node.x + node.width / 2, node.y + node.height / 2);
  }
  for (const edge of edges.values()) {
    for (const section of edge.sections) {
      for (const point of [section.startPoint, ...section.bendPoints, section.endPoint]) {
        include(point.x, point.y);
      }
    }
    if (edge.label) {
      include(edge.label.x, edge.label.y);
      include(edge.label.x + edge.label.width, edge.label.y + edge.label.height);
    }
  }
  if (!Number.isFinite(minX)) {
    return { ...layout, width: Math.max(1, layout.width), height: Math.max(1, layout.height) };
  }

  const shiftX = LAYOUT_MARGIN - minX;
  const shiftY = LAYOUT_MARGIN - minY;
  for (const node of nodes.values()) {
    node.x += shiftX;
    node.y += shiftY;
  }
  for (const edge of edges.values()) {
    for (const section of edge.sections) {
      for (const point of [section.startPoint, ...section.bendPoints, section.endPoint]) {
        point.x += shiftX;
        point.y += shiftY;
      }
    }
    if (edge.label) {
      edge.label.x += shiftX;
      edge.label.y += shiftY;
    }
  }

  return {
    width: maxX - minX + LAYOUT_MARGIN * 2,
    height: maxY - minY + LAYOUT_MARGIN * 2,
    nodes,
    edges,
  };
}

function outerExtent(
  nodes: Map<string, DiagramNodeLayout>,
  direction: DiagramDirection,
): number {
  let extent = 0;
  for (const node of nodes.values()) {
    extent = Math.max(
      extent,
      direction === 'right' ? node.y + node.height / 2 : node.x + node.width / 2,
    );
  }
  return extent;
}

function routeEdge(
  direction: DiagramDirection,
  from: DiagramNodeLayout,
  to: DiagramNodeLayout,
  self: boolean,
  outer: number,
  labelWidth: number,
  labelHeight: number,
): EdgeRoute {
  // Work along/cross the layer axis. Only self-loops have an asymmetric
  // convention: above a horizontal card, to the right of a vertical one.
  const right = direction === 'right';
  const point = (along: number, cross: number): DiagramPoint =>
    right ? { x: along, y: cross } : { x: cross, y: along };
  const start = right ? from.x : from.y;
  const end = right ? to.x : to.y;
  const a = right ? from.y : from.x;
  const b = right ? to.y : to.x;
  if (!self && end > start + 1) {
    const near = start + (right ? from.width : from.height) / 2;
    const far = end - (right ? to.width : to.height) / 2;
    const mid = (near + far) / 2;
    const straight = Math.abs(b - a) < 0.5;
    return {
      sections: [{
        startPoint: point(near, a),
        bendPoints: straight ? [] : [point(mid, a), point(mid, b)],
        endPoint: point(far, b),
      }],
      labelAnchor: point(mid, straight ? a : (a + b) / 2),
    };
  }

  const sign = self && right ? -1 : 1;
  const startSide = a + sign * (right ? from.height : from.width) / 2;
  const endSide = b + sign * (right ? to.height : to.width) / 2;
  const offset = Math.max(self ? LOOP_OFFSET : BACK_ROUTE_OFFSET,
    (right ? labelHeight : labelWidth) / 2 + 12);
  const lane = (self ? startSide : outer) + sign * offset;
  const near = self ? start - sign * 18 : start;
  const far = self ? end + sign * 18 : end;
  return {
    sections: [{
      startPoint: point(near, startSide),
      bendPoints: [point(near, lane), point(far, lane)],
      endPoint: point(far, endSide),
    }],
    labelAnchor: point((start + end) / 2, lane),
  };
}
