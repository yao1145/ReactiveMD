import type { LocalReactComponent } from './component-api';

// Only the installed stock views are known not to render context.instance.range
// or a child's absolute position. A matching manifest alone is not a proof:
// an application may supply its own implementation of the same definition.
const stock = new WeakSet<LocalReactComponent>();

export function markStockView(view: LocalReactComponent): LocalReactComponent {
  stock.add(view);
  return view;
}

export function isStockView(view: LocalReactComponent): boolean {
  return stock.has(view);
}
