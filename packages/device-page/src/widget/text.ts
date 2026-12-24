// The little markup a widget's text may have: **bold**, *slanted*, [links](https://…), lines that begin with - as a list,
// an empty line between paragraphs. It becomes elements, never HTML: whatever else stands there is shown as it is.

import { el } from '../dom.ts';

const MARKS = /\*\*(.+?)\*\*|\*(\S(?:.*?\S)?)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

export function inline(text: string): (HTMLElement | string)[] {
  const out: (HTMLElement | string)[] = [];
  let at = 0;
  for (const m of text.matchAll(MARKS)) {
    if (m.index > at) {
      out.push(text.slice(at, m.index));
    }
    at = m.index + m[0].length;
    if (m[1] !== undefined) {
      out.push(el('strong', {}, ...inline(m[1])));
    } else if (m[2] !== undefined) {
      out.push(el('em', {}, ...inline(m[2])));
    } else {
      out.push(el('a', { href: m[4], target: '_blank', rel: 'noopener noreferrer' }, m[3]!));
    }
  }
  if (at < text.length) {
    out.push(text.slice(at));
  }
  return out;
}

const ITEM = /^\s*-\s+/;
/** Paragraphs and lists, in their order. */
export function blocks(text: string): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    let lines: string[] = [];
    let items: HTMLElement[] = [];
    const flush = () => {
      if (lines.length) {
        out.push(el('p', {}, ...lines.flatMap((l, i) => (i ? [el('br'), ...inline(l)] : inline(l)))));
      }
      if (items.length) {
        out.push(el('ul', {}, ...items));
      }
      lines = [];
      items = [];
    };
    for (const l of block.split('\n').filter((x) => x.trim())) {
      if (ITEM.test(l) !== items.length > 0) {
        flush();
      }
      if (ITEM.test(l)) {
        items.push(el('li', {}, ...inline(l.replace(ITEM, ''))));
      } else {
        lines.push(l);
      }
    }
    flush();
  }
  return out;
}
