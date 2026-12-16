import { EDGE_LABEL_GAP, EDGE_NODE_GAP, LAYER_GAP } from './layout-options';
import {
  finalizeLayout,
  type DiagramEdgeLayout,
  type DiagramLayoutInput,
  type DiagramGeometry,
  type DiagramNodeLayout,
  type DiagramPoint,
} from './layout';

export const INTERACTIVE_CARD = { width: 164, height: 64 };

const HALF_GAP = LAYER_GAP / 2;
const LABEL_OFFSET = EDGE_LABEL_GAP + 1; // One-pixel edge in the layered graph.

/**
 * Convert equally spaced, clamped cubic B-spline knots to SVG Bézier
 * controls. All internal knots lie on the same lane. The first and last
 * spans have double rather than triple subdivisions (end tangents).
 */
function splineControls(knots: number[], lane: number): DiagramPoint[] {
  const last = knots.length - 1;
  const result = [{ x: knots[0], y: lane }];
  for (let i = 1; i < last; i++) {
    const x = knots[i];
    const a = x + (knots[i - 1] - x) / (i === 1 ? 2 : 3);
    const b = x + (knots[i + 1] - x) / (i === last - 1 ? 2 : 3);
    result.push({ x: a, y: lane }, { x: (a + b) / 2, y: lane }, { x: b, y: lane });
  }
  result.push({ x: knots[last], y: lane });
  return result;
}

/** One label layer (if present) lies between each pair of cards. */
function pathGeometry(input: DiagramLayoutInput): DiagramGeometry {
  const right = input.direction === 'right';
  const point = (at: number): DiagramPoint => right ? { x: at, y: 0 } : { x: 0, y: at };
  const nodes = new Map<string, DiagramNodeLayout>();
  const edges = new Map<string, DiagramEdgeLayout>();
  let cursor = 0;
  for (const [i, node] of input.nodes.entries()) {
    const length = right ? node.width : node.height;
    nodes.set(node.id, { ...point(cursor + length / 2), width: node.width, height: node.height });
    cursor += length;
    const edge = input.edges[i];
    if (!edge) break;
    const { labelWidth: w, labelHeight: h } = edge;
    const start = cursor;
    const extent = (right ? w : h) ?? 0;
    cursor += extent ? 2 * LAYER_GAP + extent : LAYER_GAP;
    const bendPoints = extent
      ? [0, 1, 2, 3, 4].map(j => point(start + HALF_GAP + j * (LAYER_GAP + extent) / 4))
      : [point(start), point(start + HALF_GAP)];
    edges.set(edge.id, {
      sections: [{ startPoint: point(start), endPoint: point(cursor), bendPoints, cubic: true }],
      label: w && h ? {
        x: right ? start + LAYER_GAP : -EDGE_LABEL_GAP - Math.round(w),
        y: right ? LABEL_OFFSET : start + LAYER_GAP,
        width: w, height: h,
      } : undefined,
    });
  }
  return finalizeLayout(input, { width: 0, height: 0, nodes, edges });
}

/**
 * A return edge adds a second port to each end card. Its label shares
 * the middle layer with either a node (odd count) or an edge label (even).
 * Only the former needs extra vertical clearance. Edges on the return
 * lane cross every intermediate layer without crossing the forward path.
 */
function cycleGeometry(input: DiagramLayoutInput): DiagramGeometry {
  const { width, height } = INTERACTIVE_CARD;
  const last = input.nodes.length - 1;
  const middle = Math.floor(input.nodes.length / 2);
  const sharesNode = input.nodes.length % 2 === 1;
  const back = input.edges[last];
  const lift = sharesNode && back.labelWidth ? EDGE_NODE_GAP : 0;
  const returnY = height / 2 + EDGE_NODE_GAP;
  const endY = returnY + height / 2 - Math.round(2 * height / 3);
  const portY = endY - height / 2 + Math.round(height / 3);
  const centerY = (i: number) => i === 0 || i === last ? endY : i === middle ? -lift : 0;
  const nodes = new Map<string, DiagramNodeLayout>();
  const edges = new Map<string, DiagramEdgeLayout>();
  const returnKnots: number[] = [];
  let x = 0;
  let labelCenter = 0;
  for (const [i, node] of input.nodes.entries()) {
    nodes.set(node.id, { x: x + width / 2, y: centerY(i), width, height });
    if (sharesNode && i === middle) labelCenter = x + width / 2;
    if (i === last) break;
    const edge = input.edges[i];
    const w = edge.labelWidth!, h = edge.labelHeight!;
    const sharesLabel = !sharesNode && i === middle - 1;
    const layer = sharesLabel ? Math.max(w, back.labelWidth ?? 0) : w;
    const start = x + width;
    x = start + LAYER_GAP * 2 + layer;
    const mid = (start + x) / 2;
    if (sharesLabel) labelCenter = mid;

    // Align the inner tangent with the label layer on the sloping side.
    const from = i === 0 ? portY : centerY(i);
    const to = i + 1 === last ? portY : centerY(i + 1);
    const lane = Math.max(from, to);
    const a = start + HALF_GAP, b = x - HALF_GAP;
    const tangent = from > to ? x - LAYER_GAP : start + LAYER_GAP;
    const knots = from === to ? [a, mid, b]
      : from > to ? [a, (a + tangent) / 2, tangent, b]
      : [a, tangent, (tangent + b) / 2, b];
    returnKnots.push(a, mid, b);
    edges.set(edge.id, {
      sections: [{
        startPoint: { x: start, y: from }, endPoint: { x, y: to },
        bendPoints: splineControls(knots, lane), cubic: true,
      }],
      label: { x: mid - w / 2, y: lane - LABEL_OFFSET - h, width: w, height: h },
    });
  }
  edges.set(back.id, {
    sections: [{
      startPoint: { x, y: returnY }, endPoint: { x: width, y: returnY },
      bendPoints: splineControls(returnKnots.reverse(), returnY), cubic: true,
    }],
    label: back.labelWidth && back.labelHeight ? {
      x: labelCenter - back.labelWidth / 2, y: returnY + LABEL_OFFSET,
      width: back.labelWidth, height: back.labelHeight,
    } : undefined,
  });
  return finalizeLayout(input, { width: 0, height: 0, nodes, edges });
}

/**
 * View-private fast path for the two ordered topologies with unambiguous
 * layer assignment. No graph search, worker, or imports outside DiagramView.
 * Other topologies (including differently ordered edges) keep full ELK.
 */
export function tryOrderedDiagramLayout(input: DiagramLayoutInput): DiagramGeometry | null {
  const { nodes, edges, direction } = input;
  const n = nodes.length;
  const cycle = edges.length === n;
  if (!n || (cycle ? n < 3 || direction !== 'right' : edges.length !== n - 1)) return null;
  const nodeIds = new Set<string>(), edgeIds = new Set<string>();
  for (const node of nodes) {
    if (!node.id || nodeIds.has(node.id) ||
      node.width !== INTERACTIVE_CARD.width || node.height !== INTERACTIVE_CARD.height) return null;
    nodeIds.add(node.id);
  }
  for (const [i, edge] of edges.entries()) {
    if (!edge.id || edgeIds.has(edge.id) || edge.from !== nodes[i].id || edge.to !== nodes[(i + 1) % n].id) return null;
    edgeIds.add(edge.id);
    const { labelWidth: w, labelHeight: h } = edge;
    if (w === undefined && h === undefined) {
      if (cycle && i < n - 1) return null; // Missing forward label layers change spacing.
    } else if (!w || !h || w < 0 || h < 0 || w > INTERACTIVE_CARD.width || h > INTERACTIVE_CARD.height) {
      return null;
    }
  }
  return cycle ? cycleGeometry(input) : pathGeometry(input);
}
