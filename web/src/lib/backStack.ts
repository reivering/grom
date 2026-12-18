import { useEffect, useRef } from 'react';

/** LIFO stack of transient UI layers (sheets, menus) that the system back
 * gesture should close before navigating. */
const stack: Array<() => void> = [];

export function popBackLayer(): boolean {
  const fn = stack.pop();
  if (!fn) return false;
  fn();
  return true;
}

/** While `active`, a back press calls `onBack` instead of navigating. */
export function useBackLayer(active: boolean, onBack: () => void) {
  const ref = useRef(onBack);
  ref.current = onBack;
  useEffect(() => {
    if (!active) return;
    const fn = () => ref.current();
    stack.push(fn);
    return () => {
      const i = stack.lastIndexOf(fn);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [active]);
}
