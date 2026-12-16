import { describe, expect, it } from 'vitest';
import {
  createDiagramLayoutFallback,
  layoutDiagram,
  type DiagramLayoutInput,
  type DiagramGeometry,
} from '../src/components/diagram/layout';
import { INTERACTIVE_CARD, tryOrderedDiagramLayout } from '../src/components/diagram/ordered-layout';

function graph(
  direction: 'right' | 'down',
  widths: number[],
  cycle = false,
): DiagramLayoutInput {
  const nodes = Array.from({ length: widths.length + (cycle ? 0 : 1) },
    (_, i) => ({ id: 'card-' + i, ...INTERACTIVE_CARD }));
  const edges = widths.map((w, i) => ({
    id: 'link-' + i,
    from: nodes[i].id,
    to: nodes[(i + 1) % nodes.length].id,
    ...(w ? { label: 'edge ' + i, labelWidth: w, labelHeight: i % 2 ? 36 : 21 } : {}),
  }));
  return { direction, nodes, edges };
}

// Spline subdivision can change a float in its last place. Compare every
// coordinate (including label rectangles and Bézier handles), not just size.
function geometry({ width, height, nodes, edges }: DiagramGeometry) {
  return JSON.parse(JSON.stringify({ width, height, nodes: [...nodes], edges: [...edges] },
    (_, value) => typeof value === 'number' ? Math.round(value * 1e7) / 1e7 : value));
}

async function expectMatchesLayered(input: DiagramLayoutInput) {
  const direct = tryOrderedDiagramLayout(input);
  expect(direct).not.toBeNull();
  const layered = await layoutDiagram(input);
  expect(layered.source).toBe('elk');
  expect(geometry(direct!)).toEqual(geometry(layered));
}

describe('interactive diagram ordered layout', () => {
  it.each(['right', 'down'] as const)('matches ELK on %s paths with and without labels', async direction => {
    for (const widths of [[], [0], [17.25], [0, 46.5, 110, 0, 22.75], [84, 0, 90.25, 108.75]]) {
      await expectMatchesLayered(graph(direction, widths));
    }
  });

  it('matches ELK for odd and even cycles, with and without an outside label', async () => {
    for (const widths of [
      [60, 60, 60], [17.25, 109.5, 0], [52.25, 31.75, 36, 110],
      [110, 96.25, 19.5, 0], [87.5, 33, 75, 52.25, 110],
      [68.75, 99, 52.25, 31.75, 36, 36, 19.5, 84],
      [110, 90, 75.75, 90, 63, 27.25, 110, 44, 0],
    ]) {
      await expectMatchesLayered(graph('right', widths, true));
    }
  });

  it('keeps an in-flight layered solve attached to its original geometry key', async () => {
    const input = graph('right', [37.5, 71.25, 19.25], true);
    const original = structuredClone(input);
    const pending = layoutDiagram(input);
    input.nodes[0].width++;
    input.edges.length = 0;
    const result = await pending;
    expect(result.source).toBe('elk');
    expect(geometry(result)).toEqual(geometry(tryOrderedDiagramLayout(original)!));
    expect(await layoutDiagram(original)).toBe(result);
  });

  it('preserves self-loop direction in the initial geometry', () => {
    for (const direction of ['right', 'down'] as const) {
      const input = graph(direction, [0], true);
      const section = createDiagramLayoutFallback(input).edges.get('link-0')!.sections[0];
      if (direction === 'right') {
        expect(section.startPoint.x - section.endPoint.x).toBe(36);
        expect(section.bendPoints[0].y).toBeLessThan(section.startPoint.y);
      } else {
        expect(section.endPoint.y - section.startPoint.y).toBe(36);
        expect(section.bendPoints[0].x).toBeGreaterThan(section.startPoint.x);
      }
    }
  });

  it('defers unsupported topologies and dimensions to the normal solver', () => {
    const branch = graph('right', [0, 0]);
    branch.edges[1].from = branch.nodes[0].id;
    const parallel = graph('right', [34, 80]);
    parallel.edges[1] = { ...parallel.edges[0], id: 'other' };
    const self = graph('right', [26]);
    self.edges[0].to = self.edges[0].from;
    const reordered = graph('right', [42, 56, 19], true);
    reordered.edges.reverse();
    const resized = graph('down', [30]);
    resized.nodes[1].height++;
    const invalidLabel = graph('right', [37]);
    invalidLabel.edges[0].labelWidth = Number.NaN;
    const duplicate = graph('right', [10, 20]);
    duplicate.edges[1].id = duplicate.edges[0].id;
    for (const input of [
      branch, parallel, self, reordered, resized, invalidLabel, duplicate,
      graph('right', [35, 0, 60], true), graph('down', [45, 55, 65], true),
      graph('right', [30, 19], true), { ...branch, edges: [] },
    ]) {
      expect(tryOrderedDiagramLayout(input)).toBeNull();
    }
  });
});
