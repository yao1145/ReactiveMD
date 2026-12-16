// Loaded only by layoutDiagram. Keep graph conversion and the ELK runtime in
// the same asynchronous chunk, including for users of the full React preset.
import * as elkEntry from 'elkjs/lib/elk.bundled.js';
import type { ELK as ElkApi, ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk.bundled.js';
import { EDGE_LABEL_GAP, EDGE_NODE_GAP, LAYER_GAP, NODE_GAP, rememberLayout } from './layout-options';
import type {
  DiagramEdgeLayout,
  DiagramEdgeSection,
  DiagramLabelRect,
  DiagramLayoutInput,
  DiagramLayoutEdgeInput,
  DiagramPoint,
  DiagramGeometry,
  DiagramNodeLayout,
} from './layout';

type ElkConstructor = new () => ElkApi;
let elkInstance: ElkApi | undefined;
const geometryCache = new Map<string, Promise<ElkNode>>();

function getElk(): ElkApi {
  // Support the UMD default and Node's CJS namespace interop.
  const imported = elkEntry as unknown as ElkConstructor & { default?: ElkConstructor & { default?: ElkConstructor } };
  const constructor = imported.default?.default ?? imported.default ?? imported;
  return elkInstance ??= new constructor();
}

function layeredGeometry(graph: ElkNode): Promise<ElkNode> {
  // ELK sees positional IDs. Diagrams with identical geometry can share
  // an in-flight layout even when their authored node and edge IDs differ.
  const key = JSON.stringify(graph);
  const cached = geometryCache.get(key);
  if (cached) return cached;
  const pending = getElk().layout(graph).catch(error => {
    if (geometryCache.get(key) === pending) geometryCache.delete(key);
    throw error;
  });
  return rememberLayout(geometryCache, key, pending);
}

export async function runElk(input: DiagramLayoutInput): Promise<DiagramGeometry> {
  const elkNodeIds = new Map<string, string>();
  const nodeIds = new Map<string, string>();
  input.nodes.forEach((node, index) => {
    const id = `n${index}`;
    elkNodeIds.set(node.id, id);
    nodeIds.set(id, node.id);
  });

  const elkEdgeIds = new Map<string, string>();
  const edgeIds = new Map<string, DiagramLayoutEdgeInput>();
  input.edges.forEach((edge, index) => {
    if (!elkNodeIds.has(edge.from) || !elkNodeIds.has(edge.to)) return;
    const id = `e${index}`;
    elkEdgeIds.set(edge.id, id);
    edgeIds.set(id, edge);
  });

  const children = input.nodes.map((node) => ({
    id: elkNodeIds.get(node.id)!,
    width: Math.max(1, node.width),
    height: Math.max(1, node.height),
  }));

  const edges: ElkExtendedEdge[] = [];
  for (const edge of input.edges) {
    const id = elkEdgeIds.get(edge.id);
    const source = elkNodeIds.get(edge.from);
    const target = elkNodeIds.get(edge.to);
    if (!id || !source || !target) continue;
    const elkEdge: ElkExtendedEdge = { id, sources: [source], targets: [target] };
    if (edge.labelWidth && edge.labelHeight) {
      // ELK skips empty text labels even when explicit dimensions are supplied.
      elkEdge.labels = [{ text: edge.label || 'label', width: edge.labelWidth, height: edge.labelHeight }];
    }
    edges.push(elkEdge);
  }

  const graph: ElkNode = {
    id: 'diagram',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': input.direction === 'down' ? 'DOWN' : 'RIGHT',
      'elk.edgeRouting': 'SPLINES',
      'elk.padding': '[top=0,left=0,bottom=0,right=0]',
      'elk.spacing.nodeNode': String(NODE_GAP),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(LAYER_GAP),
      'elk.spacing.edgeNode': String(EDGE_NODE_GAP),
      'elk.spacing.edgeEdge': '14',
      'elk.spacing.edgeLabel': String(EDGE_LABEL_GAP),
      /* Declaration order marks the primary chain; edges that close a cycle
         become reverse edges and are routed around the outside. */
      'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
    },
    children,
    edges,
  };

  const result = await layeredGeometry(graph);

  const inputSizes = new Map(input.nodes.map((node) => [node.id, node]));
  const nodes = new Map<string, DiagramNodeLayout>();
  for (const child of result.children ?? []) {
    const id = nodeIds.get(child.id);
    if (!id) continue;
    const expected = inputSizes.get(id);
    const width = child.width ?? expected?.width ?? 0;
    const height = child.height ?? expected?.height ?? 0;
    nodes.set(id, {
      x: (child.x ?? 0) + width / 2,
      y: (child.y ?? 0) + height / 2,
      width,
      height,
    });
  }
  if (nodes.size !== input.nodes.length) throw new Error('Incomplete ELK diagram geometry.');

  const edgeLayouts = new Map<string, DiagramEdgeLayout>();
  for (const edge of result.edges ?? []) {
    const original = edgeIds.get(edge.id ?? '');
    if (!original?.id) continue;
    const sections: DiagramEdgeSection[] = (edge.sections ?? []).map((section) => ({
      startPoint: { ...section.startPoint },
      endPoint: { ...section.endPoint },
      bendPoints: (section.bendPoints ?? []).map((point) => ({ ...point })),
      cubic: true,
    }));
    const label = edge.labels?.[0];
    let labelRect: DiagramLabelRect | undefined;
    if (
      label &&
      typeof label.x === 'number' &&
      typeof label.y === 'number' &&
      typeof label.width === 'number' &&
      typeof label.height === 'number'
    ) {
      labelRect = {
        x: label.x,
        y: label.y,
        width: label.width,
        height: label.height,
      };
    } else if (original.labelWidth && original.labelHeight && sections.length) {
      // Only ELK can supply a routed edge without its requested label.
      const centre = routeMidpoint(sections);
      if (centre) labelRect = {
        x: centre.x - original.labelWidth / 2, y: centre.y - original.labelHeight / 2,
        width: original.labelWidth, height: original.labelHeight,
      };
    }
    edgeLayouts.set(original.id, { sections, label: labelRect });
  }

  return {
    width: result.width ?? 0,
    height: result.height ?? 0,
    nodes,
    edges: edgeLayouts,
  };
}

function routeMidpoint(sections: DiagramEdgeSection[]): DiagramPoint | null {
  const segments: { start: DiagramPoint; end: DiagramPoint; length: number }[] = [];
  let total = 0;
  for (const section of sections) {
    const points = [section.startPoint, ...section.bendPoints, section.endPoint];
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      if (length > 0) {
        segments.push({ start, end, length });
        total += length;
      }
    }
  }
  if (segments.length === 0) return null;
  let remaining = total / 2;
  for (const segment of segments) {
    if (remaining <= segment.length) {
      const ratio = segment.length === 0 ? 0 : remaining / segment.length;
      return {
        x: segment.start.x + (segment.end.x - segment.start.x) * ratio,
        y: segment.start.y + (segment.end.y - segment.start.y) * ratio,
      };
    }
    remaining -= segment.length;
  }
  return segments[segments.length - 1].end;
}
