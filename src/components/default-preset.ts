import { markStockView } from '../react/stock-view';
import type {
  LocalComponentRender,
  LocalReactComponent,
  LocalReactPreset,
} from '../react/component-api';
import { defineReactComponent } from '../react/component-api';
import defaultPreset from '../presets/default';
import {
  CheckboxView,
  ChoicesView,
  ChecklistView,
  CounterView,
  DateView,
  InputView,
  MultiSelectView,
  NumberView,
  ProgressView,
  QuizView,
  RadioGroupView,
  RangeSliderView,
  SelectView,
  SliderView,
  TextareaView,
  TimerView,
  ToggleView,
} from './controls/controls';
import { CoordinateView } from './plot/coordinate';
import {
  AccordionView,
  AlertView,
  AnchorView,
  BadgeView,
  CardView,
  ColumnView,
  DisclosureView,
  EdgeView,
  ElseView,
  GridView,
  IfView,
  JumpView,
  OptionView,
  PanelView,
  SectionView,
  StepView,
  StepsView,
  TabView,
  TabsView,
  TextView,
  TooltipView,
  ValidationView,
} from './layout/layout';
import { DataTableView } from './table/data-table';
import { GalleryView, GalleryItemView } from './gallery/gallery';
import { TableView, TimelineView } from './shared/data-visuals';
import {
  ChartView,
  DiagramView,
  NodeView,
  PlotView,
} from './shared/visuals';

function NullView() {
  return null;
}

/** Public implementation table for the builtin preset, keyed by tag name. */
export const DEFAULT_COMPONENT_VIEWS: Readonly<Record<string, LocalComponentRender>> = Object.freeze({
  input: InputView,
  textarea: TextareaView,
  number: NumberView,
  slider: SliderView,
  'range-slider': RangeSliderView,
  coordinate: CoordinateView,
  toggle: ToggleView,
  checkbox: CheckboxView,
  date: DateView,
  select: SelectView,
  choices: ChoicesView,
  'radio-group': RadioGroupView,
  'multi-select': MultiSelectView,
  option: OptionView,
  counter: CounterView,
  timer: TimerView,
  checklist: ChecklistView,
  progress: ProgressView,
  jump: JumpView,
  anchor: AnchorView,
  text: TextView,
  section: SectionView,
  quiz: QuizView,
  panel: PanelView,
  card: CardView,
  grid: GridView,
  gallery: GalleryView,
  'gallery-item': GalleryItemView,
  tabs: TabsView,
  tab: TabView,
  steps: StepsView,
  step: StepView,
  accordion: AccordionView,
  disclosure: DisclosureView,
  if: IfView,
  else: ElseView,
  alert: AlertView,
  badge: BadgeView,
  tooltip: TooltipView,
  validation: ValidationView,
  'data-table': DataTableView,
  column: ColumnView,
  table: TableView,
  chart: ChartView,
  plot: PlotView,
  timeline: TimelineView,
  diagram: DiagramView,
  node: NodeView,
  edge: EdgeView,
  computed: NullView,
  const: NullView,
  external: NullView,
  dataset: NullView,
});

let cached: LocalReactPreset | null = null;

/**
 * Assemble the builtin React preset from the same public manifests the kernel
 * uses. Every builtin is bound with `defineReactComponent`; there is no
 * separate dispatch table or private default callback.
 */
export function createDefaultReactPreset(): LocalReactPreset {
  if (cached) return cached;
  const components: LocalReactComponent[] = [];
  for (const definition of defaultPreset.components) {
    const implementation = DEFAULT_COMPONENT_VIEWS[definition.name];
    if (!implementation) {
      throw new Error(
        `Default React preset has no implementation for builtin component <${definition.name}>.`,
      );
    }
    components.push(markStockView(defineReactComponent(definition, { render: implementation })));
  }
  cached = Object.freeze({
    id: defaultPreset.id,
    version: defaultPreset.version,
    components: Object.freeze(components),
  });
  return cached;
}

export const defaultReactPreset: LocalReactPreset = createDefaultReactPreset();
