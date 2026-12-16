import {
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { DiagramInspector, useDiagramInspector } from '../diagram/diagram-inspector';
import { INTERACTIVE_CARD, tryOrderedDiagramLayout } from '../diagram/ordered-layout';
import { localCodeUnitPrefix } from '../../local/source/source-context';
import { VisualFrame } from './visual-frame';
import { VisualMessage, Notes, VisualShell } from './visual-helpers';
import {
  createDiagramLayoutFallback,
  diagramEdgePath,
  diagramLayoutKey,
  formatLocalDiagnostic,
  layoutDiagram,
  textAttr,
  useAuthorComponentRoot,
  useComponentView,
  useResetToken,
  type DiagramLayoutInput,
  type DiagramLayoutResult,
} from '../../react/component-utils';
import type { LocalComponentContext, LocalComponentContent } from '../../react/component-api';

// A local server snapshot avoids pulling the plotting pack's hydration chunk.
const subscribeNone = () => () => {};

const DIAGRAM_NODE_WIDTH = 120;
const DIAGRAM_NODE_HEIGHT = 46;
const DIAGRAM_EDGE_LABEL_FONT_SIZE = 12.5;
const DIAGRAM_EDGE_LABEL_PAD_X = 5;
const DIAGRAM_EDGE_LABEL_PAD_Y = 3;
const DIAGRAM_EDGE_LABEL_MAX_WIDTH = 100;
const DIAGRAM_EDGE_LABEL_MAX_LINES = 2;
const DIAGRAM_EDGE_LABEL_LINE_HEIGHT = 15;

function wrapLabel(text: string, maxChars = 8, maxLines = 2): string[] {
  if (!text) return [''];
  const lines: string[] = [];
  let rest = text;
  while (rest && lines.length < maxLines - 1) {
    lines.push(rest.slice(0, maxChars));
    rest = rest.slice(maxChars);
  }
  if (rest || lines.length === 0) {
    lines.push(rest.length > maxChars ? `${localCodeUnitPrefix(rest, Math.max(1, maxChars - 1))}…` : rest);
  }
  return lines;
}

function focusNeighbor(
  event: ReactKeyboardEvent<SVGElement>,
  selector: string,
  direction: number,
): void {
  const current = event.currentTarget;
  const svg = current.ownerSVGElement ?? current.closest('svg');
  if (!svg) return;
  const items = Array.from(svg.querySelectorAll<SVGElement>(selector));
  const index = items.indexOf(current);
  if (index < 0 || items.length === 0) return;
  event.preventDefault();
  const next = items[(index + direction + items.length) % items.length];
  next?.focus();
}

function activationKey(event: ReactKeyboardEvent<SVGElement>): boolean {
  return event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar';
}

type DiagramTone = 'neutral' | 'success' | 'warning';

interface DiagramModelNode {
  id: string;
  label: string;
  tone: DiagramTone;
  children: readonly LocalComponentContent[];
}

interface DiagramModelEdge {
  key: string;
  from: string;
  to: string;
  label: string;
  metrics: DiagramLabelMetrics | null;
}

const DIAGRAM_WIDE_CHAR =
  /[ᄀ-ᅟ⺀-〿぀-㏿㐀-䶿一-鿿가-힯豈-﫿︰-﹏＀-｠￠-￦]/u;

function estimateDiagramTextWidth(text: string): number {
  let em = 0;
  for (const char of text) {
    if (DIAGRAM_WIDE_CHAR.test(char)) em += 1;
    else if (/\s/u.test(char)) em += 0.3;
    else em += 0.58;
  }
  return em * DIAGRAM_EDGE_LABEL_FONT_SIZE;
}

function fitDiagramLabelLine(text: string, maxWidth: number, fontScale = 1): string {
  if (estimateDiagramTextWidth(text) * fontScale <= maxWidth) return text;
  let line = '';
  for (const char of text) {
    if (estimateDiagramTextWidth(`${line}${char}…`) * fontScale > maxWidth) break;
    line += char;
  }
  return `${line.trimEnd()}…`;
}

function wrapDiagramLabel(label: string, maxWidth = DIAGRAM_EDGE_LABEL_MAX_WIDTH, fontScale = 1): string[] {
  const lines: string[] = [];
  let line = '';
  for (const char of label) {
    if (line && estimateDiagramTextWidth(line + char) * fontScale > maxWidth) {
      // Once the final line overflows, none of the remaining characters
      // can fit alongside the ellipsis. Keep the full accessible label below.
      if (lines.length === DIAGRAM_EDGE_LABEL_MAX_LINES - 1) {
        lines.push(fitDiagramLabelLine(line + char, maxWidth, fontScale));
        return lines;
      }
      lines.push(line);
      line = char;
    } else {
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

interface DiagramLabelMetrics {
  width: number;
  height: number;
  lines: string[];
}

function diagramLabelMetrics(label: string): DiagramLabelMetrics {
  const lines = wrapDiagramLabel(label);
  const width = lines.reduce((widest, line) => Math.max(widest, estimateDiagramTextWidth(line)), 0);
  return {
    width: width + DIAGRAM_EDGE_LABEL_PAD_X * 2,
    height: lines.length * DIAGRAM_EDGE_LABEL_LINE_HEIGHT + DIAGRAM_EDGE_LABEL_PAD_Y * 2,
    lines,
  };
}

export function DiagramView(context: LocalComponentContext) {
  const view = useComponentView(context);
  const { content, mode, t } = view;
  const interactive = mode !== 'static';
  // Every interactive diagram shares one implementation and one inspector; the
  // static pass keeps the plain node/edge list without focusable marks.
  const [inspectorReset, setInspectorReset] = useState(0);
  const [zoom, setZoom] = useState(1);
  const inspector = useDiagramInspector(interactive && context.visible, inspectorReset);
  const [localSelected, setLocalSelected] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  useResetToken(context, () => {
    setInspectorReset(value => value + 1);
    setZoom(1);
    setLocalSelected(null);
    setWriteError(null);
  });

  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const markerId = `local-diagram-arrow-${instanceId}`;
  const descriptionId = `local-diagram-description-${instanceId}`;
  const tooltipId = `local-diagram-tooltip-${instanceId}`;
  const title = textAttr(context, 'label', '') || t('Diagram', '图解');
  const directionRaw = String(context.props.direction ?? 'right').trim().toLowerCase();
  const direction = directionRaw === 'down' ? 'down' : 'right';
  const componentChildren = content.children.filter((child) => child.kind === 'component');

  const notes: string[] = [];
  const nodes: DiagramModelNode[] = [];
  const nodesById = new Map<string, DiagramModelNode>();
  for (const child of componentChildren) {
    if (child.name !== 'node') continue;
    const id = (child.attrs.id ?? '').trim();
    if (!id) {
      notes.push(t('Ignored a node without an id.', '已忽略缺少 id 的节点。'));
      continue;
    }
    if (nodesById.has(id)) {
      notes.push(t(`Duplicate node id ${id}; ignored the later node.`, `节点 id 重复（${id}），已忽略后一个节点。`));
      continue;
    }
    const toneRaw = String(child.props.tone ?? 'neutral').trim();
    const tone: DiagramTone = toneRaw === 'success' || toneRaw === 'warning' ? toneRaw : 'neutral';
    const label = typeof child.props.label === 'string'
      ? child.props.label
      : (child.attrs.label ?? id);
    const node = { id, label: label || id, tone, children: child.children };
    nodes.push(node);
    nodesById.set(id, node);
  }

  const edges: DiagramModelEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const child of componentChildren) {
    if (child.name !== 'edge') continue;
    const from = (child.attrs.from ?? '').trim();
    const to = (child.attrs.to ?? '').trim();
    if (!from || !to || !nodesById.has(from) || !nodesById.has(to)) {
      notes.push(t(`Edge ${from || '?'} → ${to || '?'} references a missing endpoint; ignored.`, `连线 ${from || '?'} → ${to || '?'} 缺少端点，已忽略。`));
      continue;
    }
    const label = typeof child.props.label === 'string' ? child.props.label : '';
    const key = `${from}\u0000${to}\u0000${label}`;
    if (edgeKeys.has(key)) {
      notes.push(t(`Duplicate edge: ${from} → ${to}${label ? ` (${label})` : ''}; ignored.`, `重复连线：${from} → ${to}${label ? `（${label}）` : ''}，已忽略。`));
      continue;
    }
    edgeKeys.add(key);
    edges.push({ key, from, to, label, metrics: label ? diagramLabelMetrics(label) : null });
  }

  const layoutInput: DiagramLayoutInput = {
    direction,
    nodes: nodes.map((entry) => ({
      id: entry.id,
      width: interactive ? INTERACTIVE_CARD.width : DIAGRAM_NODE_WIDTH,
      height: interactive ? INTERACTIVE_CARD.height : DIAGRAM_NODE_HEIGHT,
    })),
    edges: edges.map((edge) => ({
      id: edge.key,
      from: edge.from,
      to: edge.to,
      label: edge.label,
      labelWidth: edge.metrics?.width,
      labelHeight: edge.metrics?.height,
    })),
  };
  const layoutKey = diagramLayoutKey(layoutInput);
  // Keep SSR and the hydration pass identical. Only a client-side interactive
  // diagram can skip the provisional geometry and mount final paths directly.
  const hydrated = useSyncExternalStore(subscribeNone, () => true, () => false);
  const initial = useMemo(() => {
    const ordered = interactive && hydrated ? tryOrderedDiagramLayout(layoutInput) : null;
    return { layout: ordered ?? createDiagramLayoutFallback(layoutInput), ready: !!ordered };
  }, [interactive, hydrated, layoutKey]);
  const [resolvedLayout, setResolvedLayout] = useState<{ key: string; layout: DiagramLayoutResult } | null>(null);
  useEffect(() => {
    if (!hydrated || initial.ready || layoutInput.nodes.length === 0) return undefined;
    let active = true;
    layoutDiagram(layoutInput)
      .then((result) => {
        if (active) setResolvedLayout({ key: layoutKey, layout: result });
      })
      .catch(() => {
        /* The fallback already provides a usable layout. */
      });
    return () => {
      active = false;
    };
  }, [hydrated, initial.ready, layoutKey]);
  const layout = !initial.ready && resolvedLayout?.key === layoutKey ? resolvedLayout.layout : initial.layout;

  if (nodes.length === 0) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-diagram" label={title}>
          <VisualMessage message="diagram requires at least one node." kind="alert" />
          <Notes notes={notes} />
        </VisualFrame>
      </VisualShell>
    );
  }

  let runtimeSelected: string | null = null;
  try {
    const value = context.runtime.get(content);
    if (typeof value === 'string') runtimeSelected = value;
  } catch {
    runtimeSelected = null;
  }
  const initialAttr = (content.attrs.initial ?? '').trim();
  const fallbackId = initialAttr && nodesById.has(initialAttr) ? initialAttr : nodes[0].id;
  const selectedId =
    runtimeSelected && nodesById.has(runtimeSelected)
      ? runtimeSelected
      : localSelected && nodesById.has(localSelected)
        ? localSelected
        : fallbackId;
  const inspectedNode = interactive && inspector.active ? nodesById.get(inspector.active.id) : undefined;
  const relatedIds = new Set<string>();
  if (inspectedNode) {
    relatedIds.add(inspectedNode.id);
    for (const edge of edges) {
      if (edge.from === inspectedNode.id || edge.to === inspectedNode.id) {
        relatedIds.add(edge.from); relatedIds.add(edge.to);
      }
    }
  }
  const staticSelectedId =
    runtimeSelected && nodesById.has(runtimeSelected)
      ? runtimeSelected
      : initialAttr && nodesById.has(initialAttr)
        ? initialAttr
        : null;

  const select = (id: string) => {
    setLocalSelected(id);
    setWriteError(null);
    const diagnostics = context.runtime.set(content, id);
    if (diagnostics.length > 0) {
      setWriteError(diagnostics.map((diagnostic) => t(formatLocalDiagnostic(diagnostic, 'en'), formatLocalDiagnostic(diagnostic, 'zh'))).join('; '));
    }
  };

  const edgePaths: ReactNode[] = [];
  const edgeLabels: ReactNode[] = [];

  for (const edge of edges) {
    const edgeLayout = layout.edges.get(edge.key);
    if (!edgeLayout || edgeLayout.sections.length === 0) continue;
    const path = diagramEdgePath(edgeLayout.sections);
    const related = inspectedNode && (edge.from === inspectedNode.id || edge.to === inspectedNode.id);
    const edgeClass = inspectedNode ? related ? ' is-related' : ' is-muted' : '';
    edgePaths.push(
      <g key={`edge-${edge.key}`} className={`local-visual-edge${edgeClass}`}>
        <path
          d={path}
          fill="none"
          style={{ stroke: related ? 'var(--accent)' : 'var(--ink-muted)' }}
          strokeWidth={related ? 2 : 1.6}
          markerEnd={`url(#${markerId})`}
        />
      </g>,
    );
    const label = edge.metrics;
    const labelBox = edgeLayout.label;
    if (!label || !labelBox) continue;
    const labelX = labelBox.x + labelBox.width / 2;
    const labelY = labelBox.y + labelBox.height / 2;
    edgeLabels.push(
      <g key={`edge-label-${edge.key}`} className={`local-visual-edge-label-group${edgeClass}`}>
        <text className="local-visual-edge-label" x={labelX} y={labelY} textAnchor="middle" dominantBaseline="middle">
          {label.lines.map((line, index) => (
            <tspan
              key={index}
              x={labelX}
              y={labelY + (index - (label.lines.length - 1) / 2) * DIAGRAM_EDGE_LABEL_LINE_HEIGHT}
            >
              {line}
            </tspan>
          ))}
        </text>
      </g>,
    );
  }

  return (
    <VisualShell context={context}>
      <VisualFrame
        className={`local-visual-diagram${interactive ? ' rmd-diagram' : ' local-static-diagram'}`}
        label={title}
        component="diagram"
      >
        {interactive ? <div className="rmd-diagram-toolbar" data-rmd-part="toolbar">
          <span>{t(`${nodes.length} nodes · ${edges.length} connections`, `${nodes.length} 个节点 · ${edges.length} 条连线`)}</span>
          <div className="rmd-diagram-zoom" role="group" aria-label={t('Diagram zoom', '图解缩放')}>
            <button type="button" data-rmd-appearance="custom" aria-label={t('Zoom out', '缩小图解')} disabled={zoom <= .2} onClick={() => { inspector.close(); setZoom(value => Math.max(.2, Math.round((value - .15) * 100) / 100)); }}>−</button>
            <button type="button" data-rmd-appearance="custom" aria-label={t('Reset zoom', '重置缩放')} onClick={() => { inspector.close(); setZoom(1); }}>{Math.round(zoom * 100)}%</button>
            <button type="button" data-rmd-appearance="custom" aria-label={t('Zoom in', '放大图解')} disabled={zoom >= 1.6} onClick={() => { inspector.close(); setZoom(value => Math.min(1.6, Math.round((value + .15) * 100) / 100)); }}>+</button>
            <button type="button" data-rmd-appearance="custom" onClick={event => { inspector.close(); const available = event.currentTarget.closest('figure')?.querySelector('.rmd-diagram-stage')?.clientWidth ?? layout.width; setZoom(Math.max(.2, Math.min(1.25, (available - 24) / layout.width))); }}>{t('Fit', '适应宽度')}</button>
          </div>
        </div> : null}
        <div className={`local-visual-svg-wrap${interactive ? ' rmd-diagram-stage' : ''}`} data-rmd-part="plot">
          <svg
            className="local-visual-svg local-visual-diagram-svg"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={interactive ? layout.width * zoom : layout.width}
            height={interactive ? layout.height * zoom : layout.height}
            role="group"
            aria-label={
              interactive
                ? t(`${title}, with ${nodes.length} nodes and ${edges.length} edges; focus a node to inspect and press Enter to select`, `${title}，共 ${nodes.length} 个节点、${edges.length} 条连线；聚焦查看说明，回车选择节点`)
                : t(
                    `${title}, with ${nodes.length} nodes and ${edges.length} edges`,
                    `${title}，共 ${nodes.length} 个节点、${edges.length} 条连线`,
                  )
            }
            aria-describedby={descriptionId}
          >
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="8"
                markerHeight="8"
                markerUnits="userSpaceOnUse"
                orient="auto-start-reverse"
              >
                <path d="M 1 1 L 9 5 L 1 9 L 3 5 Z" style={{ fill: 'var(--ink-muted)' }} />
              </marker>
            </defs>
            {edgePaths}
            {nodes.map((entry) => {
              const position = layout.nodes.get(entry.id);
              if (!position) return null;
              const selected = interactive
                ? entry.id === selectedId
                : staticSelectedId !== null && entry.id === staticSelectedId;
              const lines = interactive
                ? wrapDiagramLabel(entry.label.replace(/\s+/gu, ' ').trim(), position.width - 32, 13 / DIAGRAM_EDGE_LABEL_FONT_SIZE)
                : wrapLabel(entry.label, 8, 2);
              return (
                <g
                  key={`node-${entry.id}`}
                  className={`local-visual-node local-visual-node-${entry.tone}${selected ? ' is-selected' : ''}${inspectedNode?.id === entry.id ? ' is-active' : ''}${inspectedNode && !relatedIds.has(entry.id) ? ' is-muted' : ''}`}
                  data-diagram-node={interactive ? '' : undefined}
                  data-rmd-part="node"
                  transform={`translate(${position.x} ${position.y})`}
                  role={interactive ? 'button' : undefined}
                  tabIndex={interactive ? 0 : undefined}
                  aria-pressed={interactive ? selected : undefined}
                  aria-label={interactive ? entry.label : undefined}
                  aria-haspopup={interactive ? 'dialog' : undefined}
                  aria-expanded={interactive ? inspectedNode?.id === entry.id : undefined}
                  aria-controls={interactive && inspectedNode?.id === entry.id ? tooltipId : undefined}
                  aria-describedby={interactive && inspectedNode?.id === entry.id ? `${tooltipId}-body` : undefined}
                  onPointerEnter={interactive ? event => inspector.show(entry.id, event.currentTarget, 'pointer') : undefined}
                  onPointerLeave={interactive ? () => inspector.leave() : undefined}
                  onFocus={interactive ? event => inspector.show(entry.id, event.currentTarget, 'focus') : undefined}
                  onBlur={interactive ? () => inspector.leave('focus') : undefined}
                  onClick={interactive ? event => { select(entry.id); inspector.show(entry.id, event.currentTarget, 'click'); } : undefined}
                  onKeyDown={
                    interactive
                      ? (event: ReactKeyboardEvent<SVGElement>) => {
                          if (activationKey(event)) {
                            event.preventDefault();
                            select(entry.id);
                            inspector.show(entry.id, event.currentTarget, 'click');
                            return;
                          }
                          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                            focusNeighbor(event, '[data-diagram-node]', 1);
                          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                            focusNeighbor(event, '[data-diagram-node]', -1);
                          }
                        }
                      : undefined
                  }
                >
                  {interactive ? null : <title>{entry.label}</title>}
                  <rect
                    className="local-visual-node-shape"
                    x={-position.width / 2}
                    y={-position.height / 2}
                    width={position.width}
                    height={position.height}
                    rx={interactive ? 12 : 10}
                  />
                  <text className="local-visual-node-text" textAnchor="middle">
                    {lines.map((line, lineIndex) => (
                      <tspan key={lineIndex} x={0} y={(lineIndex - (lines.length - 1) / 2) * 16 + 4}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                </g>
              );
            })}
            {edgeLabels}
          </svg>
        </div>
        {interactive ? <>
          <p className="rmd-diagram-hint">{t('Hover or focus to inspect · Click to select · Esc to close', '悬浮或聚焦查看说明 · 点击选择 · Esc 关闭')}</p>
          {inspectedNode ? <DiagramInspector inspector={inspector} id={tooltipId} title={inspectedNode.label} tone={inspectedNode.tone} closeLabel={t('Close node details', '关闭节点说明')}>
            {inspectedNode.children.length ? view.render(inspectedNode.children) : <p>{t('This node has no description.', '此节点没有说明。')}</p>}
          </DiagramInspector> : null}
        </> : (
          <div className="local-visual-diagram-detail local-static-diagram-detail">
            <dl className="local-static-diagram-nodes">
              {nodes.map((entry) => (
                <div key={`static-node-${entry.id}`} className="local-static-diagram-node">
                  <dt>{entry.label}</dt>
                  <dd>
                    {entry.children.length > 0 ? (
                      view.render(entry.children)
                    ) : (
                      <span>{t('This node has no description.', '此节点没有说明。')}</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        <ul id={descriptionId} className="local-visual-sr-only" aria-label={t('Nodes and edges', '节点与连线')}>
          {nodes.map((entry) => (
            <li key={`description-node-${entry.id}`}>{entry.label}</li>
          ))}
          {edges.map((edge) => {
            const from = nodesById.get(edge.from);
            const to = nodesById.get(edge.to);
            return (
              <li key={`description-edge-${edge.key}`}>
                {from?.label ?? edge.from} → {to?.label ?? edge.to}
                {edge.label ? ` (${edge.label})` : ''}
              </li>
            );
          })}
        </ul>
        {writeError ? <VisualMessage message={writeError} kind="alert" /> : null}
        <Notes notes={notes} />
      </VisualFrame>
    </VisualShell>
  );
}

export function NodeView(context: LocalComponentContext) {
  const authorRoot = useAuthorComponentRoot(context);
  const view = useComponentView(context);
  return <div className="local-tabpanel-body" {...authorRoot()}>{view.render()}</div>;
}
