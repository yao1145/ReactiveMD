import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import { LocalDocumentView } from '../src/react/rendering/document/LocalDocumentView';
import { createLocalConfig, defineLocalComponent } from '../src/sdk';
import {
  createReactConfig,
  defineReactComponent,
  type LocalComponentContext,
} from '../src/react/sdk';
import {
  classifySwipe,
  isEditableTarget,
  useComponentState,
  type UseComponentStateOptions,
  type UseComponentStateResult,
} from '../src/react/runtime';
import { LOCAL_COMPONENT_STATE_DOCUMENT_FORMAT, LOCAL_COMPONENT_STATE_FORMAT } from '../src/runtime-services';

interface GameState {
  score: number;
}

function isGameState(value: unknown): value is GameState {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && typeof (value as Record<string, unknown>).score === 'number';
}

describe('swipe classification', () => {
  it('requires the threshold and respects the axis lock', () => {
    expect(classifySwipe(5, 5, 'both', 24)).toBeNull();
    expect(classifySwipe(-30, 8, 'both', 24)).toBe('left');
    expect(classifySwipe(30, 8, 'horizontal', 24)).toBe('right');
    expect(classifySwipe(8, 30, 'horizontal', 24)).toBeNull();
    expect(classifySwipe(8, -30, 'vertical', 24)).toBe('up');
    expect(classifySwipe(8, 30, 'vertical', 24)).toBe('down');
  });

  it('handles non-element targets without a DOM', () => {
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe('useComponentState', () => {
  function definition() {
    return defineLocalComponent({
      id: 'example/state-probe',
      name: 'state-probe',
      version: '1.0.0',
      protocol: 'reactive-md-component/v1',
      form: 'leaf',
      props: { 'state-key': { kind: 'string' } },
      capabilities: { interactive: true, static: true, ssr: true, offline: true },
    });
  }

  function mount(
    initial: unknown,
    options?: Partial<UseComponentStateOptions<GameState>>,
  ): { result: UseComponentStateResult<GameState>; runtime: ReturnType<typeof createLocalRuntime> } {
    let captured: UseComponentStateResult<GameState> | null = null;
    const Probe = defineReactComponent(definition(), {
      render: (context: LocalComponentContext) => {
        captured = useComponentState<GameState>(context, {
          initial: () => ({ score: 0 }),
          validate: isGameState,
          version: options?.version ?? 1,
          ...options,
        });
        return <span>{captured.value.score}</span>;
      },
    });
    const config = createLocalConfig({ components: [definition()] });
    const reactConfig = createReactConfig(config, { components: [Probe] });
    const compiled = compileLocal('<state-probe state-key="demo">', { config });
    if (!compiled.ok) throw new Error('compile failed');
    const runtime = createLocalRuntime(compiled.document, {
      documentId: 'doc',
      componentState: initial,
    });
    // The returned callbacks belong to a live runtime, not just to the SSR render.
    onTestFinished(() => runtime.dispose());
    renderToStaticMarkup(
      <LocalDocumentView document={compiled.document} runtime={runtime} reactConfig={reactConfig} mode="static" />,
    );
    if (captured === null) throw new Error('probe did not render');
    return { result: captured, runtime };
  }

  function sidecar(key: string, data: unknown, stateVersion = 1): unknown {
    return {
      format: LOCAL_COMPONENT_STATE_DOCUMENT_FORMAT,
      records: {
        [key]: {
          format: LOCAL_COMPONENT_STATE_FORMAT,
          component: 'example/state-probe',
          componentVersion: '1.0.0',
          stateVersion,
          key,
          data,
        },
      },
    };
  }

  it('restores valid state and saves explicitly', () => {
    const stateKey = 'doc:doc:state:demo';

    const first = mount(sidecar(stateKey, { score: 3 }));
    expect(first.result.loaded).toBe(true);
    expect(first.result.value).toEqual({ score: 3 });
    expect(first.result.error).toBeNull();
    expect(first.result.save().ok).toBe(true);
    expect(first.runtime.services?.state.snapshot().records[stateKey]?.data).toEqual({ score: 3 });
    first.result.clear();
    expect(first.runtime.services?.state.snapshot().records[stateKey]).toBeUndefined();

    first.runtime.dispose();
    expect(first.result.save({ score: 9 })).toMatchObject({
      ok: false, diagnostics: [{ code: 'local.runtime.state.stale-handle' }],
    });
    expect(first.runtime.services?.state.snapshot().records[stateKey]).toBeUndefined();
  });

  it('falls back when the saved version or shape is invalid', () => {
    // An invalid version must not cause repeated render-time identity changes.
    const invalid = mount(undefined, { version: NaN });
    expect(invalid.result.save().ok).toBe(false);
    const version = mount(sidecar('doc:doc:state:demo', { score: 9 }, 2));
    expect(version.result.loaded).toBe(false);
    expect(version.result.value).toEqual({ score: 0 });
    expect(version.result.error).toMatch(/version/);

    const shape = mount(sidecar('doc:doc:state:demo', { score: 'nine' }));
    expect(shape.result.loaded).toBe(false);
    expect(shape.result.value).toEqual({ score: 0 });
    expect(shape.result.error).toMatch(/shape/);
  });

  it('only migrates older matching state, validates the result and never writes during SSR', () => {
    const key = 'doc:doc:state:demo';
    const onLifecycle = vi.fn();
    const migrate = vi.fn((data: unknown, from: number) =>
      from === 1 && typeof data === 'number' ? { score: data } : undefined);
    const migrated = mount(sidecar(key, 8), { version: 2, migrate, onLifecycle });
    expect(migrated.result).toMatchObject({ loaded: true, error: null, value: { score: 8 } });
    expect(onLifecycle).not.toHaveBeenCalled();
    expect(migrated.runtime.services!.state.snapshot().records[key]).toMatchObject({ stateVersion: 1, data: 8 });
    expect(migrated.result.save().record).toMatchObject({ stateVersion: 2, data: { score: 8 } });
    expect(mount(sidecar(key, 2, 3), { version: 2, migrate }).result.error).toMatch(/version/);
    expect(migrate).toHaveBeenCalledTimes(1);
    expect(mount(sidecar(key, 2), { version: 2, migrate: () => undefined }).result.error).toMatch(/version/);
    expect(mount(sidecar(key, 2), { version: 2, migrate: () => ({ score: 'bad' } as unknown as GameState) }).result.error).toMatch(/shape/);
    expect(mount(sidecar(key, 2), { version: 2, migrate: () => { throw new Error('secret'); } }).result.error)
      .toBe('The component could not migrate the saved state.');
    expect(mount(sidecar(key, 2), { validate: (_data: unknown): _data is GameState => {
      throw new Error('bad');
    } }).result.loaded).toBe(false);
  });

  it('infers validated scalar props without narrowing the dynamic failure value', () => {
    const props = {
      title: { kind: 'string' }, count: { kind: 'number', default: 1 }, locked: { kind: 'boolean' },
      tone: { kind: 'enum', enum: ['quiet', 'bold'] },
      width: { kind: 'enum', enum: ['auto'], allowPositiveNumber: true },
    } as const;
    const manifest = defineLocalComponent<typeof props>({ ...definition(), props });
    const component = defineReactComponent(manifest, {
      render: context => {
        expectTypeOf(context.props.title).toEqualTypeOf<string | null>();
        expectTypeOf(context.props.count).toEqualTypeOf<number | null>();
        expectTypeOf(context.props.locked).toEqualTypeOf<boolean | null>();
        expectTypeOf(context.props.tone).toEqualTypeOf<'quiet' | 'bold' | null>();
        expectTypeOf(context.props.width).toEqualTypeOf<string | null>();
        return null;
      },
      renderStatic: context => {
        expectTypeOf(context.props.count).toEqualTypeOf<number | null>();
        return null;
      },
    });
    expect(component.definition).toEqual(defineLocalComponent({ ...definition(), props }));
    expect(structuredClone(manifest)).toEqual(manifest);
  });
});
