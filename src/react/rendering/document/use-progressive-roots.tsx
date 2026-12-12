import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { LocalDocument } from '../../../local/types';
import type { RenderEnv } from './view-render-context';
import { indexProgressiveRoots, PAGE } from './progressive-index';

const subscribe = () => () => {};
const client = () => typeof window !== 'undefined' && typeof requestAnimationFrame === 'function';
const server = () => false;
type Selection = ReadonlySet<number> | null;

/** The SSR/hydration path and subsequent edits never hide already mounted controls. */
export function useProgressiveRoots(env: RenderEnv, doc: LocalDocument, enabled: boolean) {
  const browser = useSyncExternalStore(subscribe, client, server);
  const mounted = useRef({ browser, runtime: env.runtime, doc });
  const [state, setState] = useState<{ doc: LocalDocument; ready: Selection } | null>(null);
  const complete = state?.doc === doc && !state.ready;
  const eligible = !complete && enabled && browser && mounted.current.browser && doc.nodes.length > PAGE * 3
    && !window.location.hash && (mounted.current.runtime !== env.runtime || mounted.current.doc === doc);
  const plan = useMemo(() => eligible ? indexProgressiveRoots(doc, env.dependencies, window.innerHeight) : null,
    [eligible, doc, env.dependencies]);
  const ready = plan && (state?.doc === doc ? state.ready : plan.first);
  const rootRef = env.rootRef;

  useLayoutEffect(() => {
    const previous = mounted.current;
    if (previous.doc === doc && previous.runtime === env.runtime) return;
    // Once the user edits a live document, project it in full. Retain neither
    // the original IR nor its declaration map throughout the edit session.
    mounted.current = { browser: previous.runtime !== env.runtime && browser, runtime: env.runtime, doc };
    setState(null);
  }, [doc, env.runtime, browser]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!plan?.first || !root) return;
    let active = true;
    let frame = 0;
    let next = plan.start;
    let batch = 2;
    let previousFrame = 0;
    const pages = new Set<number>();
    const finish = () => {
      if (active) flushSync(() => setState({ doc, ready: null }));
    };
    const follow = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('a[href^="#"]')) finish();
    };
    const tab = (event: KeyboardEvent) => { if (event.key === 'Tab') finish(); };
    // Read-ahead works in nested scrollports too. A page is mounted once;
    // scrolling backwards never tears down subscriptions or component state.
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) pages.add(Number((entry.target as HTMLElement).dataset.rmdDeferred));
      }
    }, { rootMargin: '400px' });
    for (const gap of root.querySelectorAll(':scope > [data-rmd-deferred]')) observer?.observe(gap);
    const advance = (time: number) => {
      if (!active) return;
      const starts = [...pages];
      pages.clear();
      // Grow while the browser keeps up and back off after a long frame.
      // Prioritize a distant scroll target over all background work.
      if (previousFrame) batch = time - previousFrame > 25
        ? Math.max(1, Math.floor(batch / 2)) : Math.min(8, batch + 1);
      previousFrame = time;
      for (let i = 0; i < batch && next < doc.nodes.length; i++) {
        starts.push(next);
        next += PAGE;
      }
      setState(previous => {
        const current = previous?.doc === doc ? previous.ready : plan.first;
        return current ? { doc, ready: plan.expand(current, starts) } : previous;
      });
      if (next < doc.nodes.length) frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(advance); });
    window.addEventListener('beforeprint', finish);
    window.addEventListener('hashchange', finish);
    root.addEventListener('rmd:reveal', finish);
    root.addEventListener('click', follow, true);
    root.addEventListener('keydown', tab, true);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('beforeprint', finish);
      window.removeEventListener('hashchange', finish);
      root.removeEventListener('rmd:reveal', finish);
      root.removeEventListener('click', follow, true);
      root.removeEventListener('keydown', tab, true);
    };
  }, [plan, rootRef, doc]);

  if (!ready) return undefined;
  // Group consecutive holes without wrapping mounted siblings. Their original
  // React keys, source positions and CSS parent selectors remain unchanged.
  return (index: number): ReactNode | undefined => {
    if (ready.has(index)) return undefined;
    if (index % PAGE && !ready.has(index - 1)) return null;
    let end = index + 1;
    while (end < doc.nodes.length && end % PAGE && !ready.has(end)) end++;
    return <div key={'deferred:' + index} aria-hidden="true" data-rmd-deferred={index - index % PAGE}
      style={{ height: (end - index) * 52, overflowAnchor: 'none' }} />;
  };
}
