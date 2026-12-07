import { useState } from "react";

export type Cursor = number | string;
export type Page<T> = { items: T[]; nextCursor: Cursor | null };

export function usePager() {
  const [positions, setPositions] = useState<Cursor[]>([]);
  return {
    after: positions.at(-1),
    canGoBack: positions.length > 0,
    reset: () => setPositions([]),
    previous: () => setPositions((current) => current.slice(0, -1)),
    next: (cursor: Cursor) => setPositions((current) => [...current, cursor]),
  };
}
