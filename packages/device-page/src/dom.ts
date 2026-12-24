// Small things for a page without a framework.

type Child = globalThis.Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) {
      continue;
    }
    if (k.startsWith('on') && typeof v === 'function') {
      e.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'style') {
      e.style.cssText = String(v); // the page's CSP lets no style attribute be written
    } else {
      e.setAttribute(k, v === true ? '' : String(v));
    }
  }
  e.append(...children.filter((c): c is globalThis.Node | string => c !== null && c !== undefined && c !== false));
  return e;
}

/** A word of the page's own, as the engraved ones are written. */
export const caps = (s: string): string => s.toUpperCase();

/** `0xRRGGBB` as CSS writes it. */
export const rgb = (n: number): string => `#${(n & 0xffffff).toString(16).padStart(6, '0')}`;

/** `localStorage`, or a place that forgets where the browser gives none (some private windows). */
export function storage(): Storage | { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } {
  try {
    localStorage.setItem('fractonica.try', '1');
    localStorage.removeItem('fractonica.try');
    return localStorage;
  } catch {
    const all = new Map<string, string>();
    return { getItem: (k) => all.get(k) ?? null, setItem: (k, v) => void all.set(k, v), removeItem: (k) => void all.delete(k) };
  }
}
