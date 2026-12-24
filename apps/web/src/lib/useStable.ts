import { useRef } from 'react';

/** The value given before while the new one says the same, so what is built from it is not built again on each poll. */
export function useStable<T>(value: T): T {
  const kept = useRef(value);
  if (kept.current !== value && JSON.stringify(kept.current) !== JSON.stringify(value)) kept.current = value;
  return kept.current;
}
