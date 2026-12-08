import type { LocalComponentRender } from '../react/component-api';

const controls = {
  choices: 'ChoicesView', 'radio-group': 'RadioGroupView',
  'multi-select': 'MultiSelectView', progress: 'ProgressView', timer: 'TimerView',
  quiz: 'QuizView', counter: 'CounterView', checklist: 'ChecklistView',
} as const;
const layouts = {
  jump: 'JumpView', anchor: 'AnchorView', text: 'TextView', section: 'SectionView', card: 'CardView',
  grid: 'GridView', tabs: 'TabsView', tab: 'TabView', steps: 'StepsView', step: 'StepView',
  accordion: 'AccordionView', disclosure: 'DisclosureView', if: 'IfView', else: 'ElseView',
  alert: 'AlertView', badge: 'BadgeView', tooltip: 'TooltipView', validation: 'ValidationView',
} as const;
const galleries = { gallery: 'GalleryView', 'gallery-item': 'GalleryItemView' } as const;
const structural = { column: 'ColumnView', option: 'OptionView', edge: 'EdgeView' } as const;
const dataVisuals = { table: 'TableView', timeline: 'TimelineView' } as const;

const loaders = new Map<string, () => Promise<LocalComponentRender>>();

// The document already has the default manifests and stylesheet. Share each
// pending implementation import across all components that need the module.
function register<Module>(load: () => Promise<Module>, exports: Readonly<Record<string, keyof Module>>): void {
  let pending: Promise<Module> | undefined;
  for (const [name, exportName] of Object.entries(exports)) {
    loaders.set(name, async () => {
      pending ??= load().catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
      return (await pending)[exportName] as LocalComponentRender;
    });
  }
}

register(() => import('./controls/controls'), controls);
register(() => import('./controls/boolean-views'), { toggle: 'ToggleView', checkbox: 'CheckboxView' });
register(() => import('./controls/date-view'), { date: 'DateView' });
register(() => import('./controls/text-fields'), { input: 'InputView', textarea: 'TextareaView' });
register(() => import('./controls/select'), { select: 'SelectView' });
register(() => import('./controls/numeric-sliders'), { 'range-slider': 'RangeSliderView' });
register(() => import('./plot/coordinate'), { coordinate: 'CoordinateView' });
register(() => import('./layout/layout'), layouts);
register(() => import('./layout/structural-views'), structural);
register(() => import('./gallery/gallery'), galleries);
register(() => import('./table/data-table'), { 'data-table': 'DataTableView' });
register(() => import('./shared/data-visuals'), dataVisuals);
register(() => import('./shared/chart-view'), { chart: 'ChartView' });
register(() => import('./shared/plot-view'), { plot: 'PlotView' });
register(() => import('./shared/diagram-view'), { diagram: 'DiagramView', node: 'NodeView' });

export function loadDefaultComponentView(name: string): Promise<LocalComponentRender> | undefined {
  return loaders.get(name)?.();
}
