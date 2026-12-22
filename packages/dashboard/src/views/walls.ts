// The walls this browser keeps (state/wall.ts has their rules): one value in localStorage, the same in every tab.

import { useSyncExternalStore } from 'react';

import { addViews, readWalls, type Walls, WALLS_KEY, type WallView } from '../state/wall.ts';

let value: Walls | null = null;
const listeners = new Set<() => void>();

function stored(): string | null {
  try {
    return localStorage.getItem(WALLS_KEY);
  } catch {
    return null;
  }
}

function get(): Walls {
  return (value ??= readWalls(stored()));
}

export function changeWalls(fn: (w: Walls) => Walls): void {
  const next = fn(get());
  if (next === value) {
    return;
  }
  value = next;
  try {
    localStorage.setItem(WALLS_KEY, JSON.stringify(next));
  } catch {
    // a private window: the wall lasts as long as the page
  }
  listeners.forEach((l) => l());
}

export const putOnWall = (views: readonly WallView[]): void => changeWalls((w) => addViews(w, views));

function subscribe(l: () => void): () => void {
  listeners.add(l);
  const other = (e: StorageEvent) => {
    if (e.key === WALLS_KEY) {
      value = readWalls(e.newValue);
      l();
    }
  };
  addEventListener('storage', other);
  return () => {
    listeners.delete(l);
    removeEventListener('storage', other);
  };
}

export const useWalls = (): Walls => useSyncExternalStore(subscribe, get, get);
