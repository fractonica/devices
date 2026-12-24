// The SHOW block's choices as screen_show's input, or widget_show's for a question (pages/device/panels/show.tsx), why
// it cannot be sent yet, and what was asked on a screen in words.

import { CLOCK_FACES, type ClockFace, type WidgetState } from '@fractonica/protocol/widget';

import type { OpInput } from '../api/types.ts';

export type ShowWhat = 'text' | 'question' | 'clock' | 'view' | 'page';

export const SHOW_WHAT: readonly { what: ShowWhat; label: string }[] = [
  { what: 'text', label: 'Text' },
  { what: 'question', label: 'A question' },
  { what: 'clock', label: 'The clock' },
  { what: 'view', label: 'A device, live' },
  { what: 'page', label: 'An address' },
];

export const FACES: readonly { face: ClockFace; label: string }[] = CLOCK_FACES.map((face) => ({ face, label: { instrument: 'Instrument', reading: 'Reading', 'earth-phase': 'Earth phase' }[face] }));

export interface Said {
  text: string;
  ask: string;
  /** The answers to choose from, a comma between them; empty: whoever answers types. */
  options: string;
  face: ClockFace;
  emoji: string;
  /** 0xRRGGBB. */
  color: number;
  /** `<device>/<instance>`. */
  view: string;
  url: string;
}

/** The address as the hub takes it: http is what a device of the house speaks, so a bare one gets it. */
export function addressOf(url: string): string | null {
  const t = url.trim();
  if (!t) {
    return null;
  }
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

/** What is still missing; null: it can be shown. */
export function showWhy(what: ShowWhat, s: Said): string | null {
  switch (what) {
    case 'text':
      return s.text.trim() || s.emoji.trim() ? null : 'Type some words or an emoji first.';
    case 'question':
      return !s.ask.trim() ? 'Type the question first.' : optionsOf(s.options).length === 1 ? 'One answer is no choice: give two or more, or none.' : null;
    case 'clock':
      return null;
    case 'view':
      return s.view ? null : 'Choose an instrument first.';
    case 'page':
      return addressOf(s.url) ? null : 'Type an address first.';
  }
}

export const optionsOf = (text: string): string[] => [...new Set(text.split(',').map((x) => x.trim()).filter(Boolean))];

/** The question as a widget with one part; a few answers are large buttons, and one press is the answer (as `fr ask`). */
export function askWidget(s: Said): OpInput<'widget_show'>['widget'] {
  const options = optionsOf(s.options);
  return { from: 'the hub', parts: [options.length > 4 ? { choice: 'answer', ask: s.ask.trim(), options } : options.length ? { buttons: 'answer', ask: s.ask.trim(), options } : { words: 'answer', ask: s.ask.trim() }] };
}

export function showInput(what: Exclude<ShowWhat, 'question'>, s: Said): Omit<OpInput<'screen_show'>, 'device' | 'instance'> {
  switch (what) {
    case 'text':
      return {
        what,
        ...(s.text.trim() ? { value: s.text.trim() } : {}),
        ...(s.emoji.trim() ? { emoji: s.emoji.trim() } : {}),
        ...(s.color !== 0xffffff ? { color: s.color.toString(16).padStart(6, '0') } : {}),
      };
    case 'clock':
      return { what, value: s.face };
    case 'view':
      return { what, value: s.view };
    case 'page':
      return { what, value: addressOf(s.url) ?? s.url };
  }
}

export const WIDGET_WORDS: Readonly<Record<WidgetState, string>> = { waiting: 'not on the screen yet', shown: 'on the screen', answered: 'answered', declined: 'not now', expired: 'time was up', ended: 'taken off' };

/** What a widget is called in a list: its title, else what it asks first. */
export function widgetName(w: { title?: string | undefined; spec?: unknown }): string {
  const spec = w.spec as { pages?: { parts: Record<string, unknown>[] }[] } | undefined;
  const ask = spec?.pages?.flatMap((p) => p.parts).find((p) => typeof p.ask === 'string')?.ask;
  return w.title ?? (ask as string | undefined) ?? 'A page';
}

/** One answer as a line; a file by its name. */
export function answerText(v: unknown): string {
  if (Array.isArray(v)) {
    return v.map(answerText).join(', ');
  }
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    if (typeof o.name === 'string') {
      return o.name;
    }
    return Object.entries(o).map(([k, x]) => `${k} ${answerText(x)}`).join(', ');
  }
  return typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'number' ? String(Number(v.toPrecision(4))) : String(v);
}
