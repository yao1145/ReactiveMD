import { startTransition, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { LocalDocument } from '../../../local/types';
import type { RenderEnv } from './view-render-context';
import { indexProgressiveRoots, PAGE } from './progressive-index';

const subscribe = () => () => {};
const client = () => typeof window !== 'undefined' && typeof requestAnimationFrame === 'function';
const server = () => false;

/** The SSR/hydration path and subsequent edits never hide already mounted controls. */
export function useProgressiveRoots(env: RenderEnv, doc: LocalDocument, enabled: boolean) {
  const browser = useSyncExternalStore(subscribe, client, server);
  const mounted = useRef({ browser, runtime: env.runtime, doc });
  const [completed, setCompleted] = useState<LocalDocument | null>(null);
  const eligible = completed !== doc && enabled && browser && mounted.current.browser && doc.nodes.length > PAGE * 3
    && !window.location.hash && (mounted.current.runtime !== env.runtime || mounted.current.doc === doc);
  const plan = useMemo(() => eligible ? indexProgressiveRoots(doc, env.dependencies, window.innerHeight) : null,
    [eligible, doc, env.dependencies]);
  const ready = plan?.first;
  const rootRef = env.rootRef;

  useLayoutEffect(() => {
    const previous = mounted.current;
    if (previous.doc === doc && previous.runtime === env.runtime) return;
    // Once the user edits a live document, project it in full. Retain neither
    // the original IR nor its declaration map throughout the edit session.
    mounted.current = { browser: previous.runtime !== env.runtime && browser, runtime: env.runtime, doc };
    setCompleted(null);
  }, [doc, env.runtime, browser]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!plan?.first || !root) return;
    let active = true;
    let frame = 0;
    const finish = () => {
      if (active) flushSync(() => setCompleted(doc));
    };
    const follow = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('a[href^="#"]')) finish();
    };
    const tab = (event: KeyboardEvent) => { if (event.key === 'Tab') finish(); };
    // Immediately fill a gap if the estimate is too short or the reader
    // scrolls into deferred content before React completes its transition.
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) finish();
    });
    for (const gap of root.querySelectorAll(':scope > [data-rmd-deferred]')) observer?.observe(gap);
    // Yield one real frame to the first viewport. React can interrupt the
    // remaining render on input. Publish the rest in one commit so a long
    // article does not re-run style/layout and reconcile every previous page
    // on every animation frame. A reveal or print still takes priority.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!active) return;
        startTransition(() => setCompleted(doc));
      });
    });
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
