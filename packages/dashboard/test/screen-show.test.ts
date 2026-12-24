// The SHOW block of a screen that is a page (design web-device-w1; src/state/screen-show.ts, pages/device/panels/
// show.tsx, display.tsx): what it asks of the hub, what it waits for, and where it is drawn: on a browser, not on a board.

import { QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { checkWidget, findOp } from '@fractonica/protocol';
import { CATALOG } from '@fractonica/protocol/gen';

import type { InstanceView } from '../src/state/caps.ts';
import { visibleMembers } from '../src/state/caps.ts';
import { addressOf, answerText, askWidget, type Said, SHOW_WHAT, showInput, type ShowWhat, showWhy, widgetName } from '../src/state/screen-show.ts';

vi.mock('@tanstack/react-router', async () => {
  const { createElement: h } = await import('react');
  return { Link: ({ children }: { children?: never }) => h('a', { href: '#' }, children), useSearch: () => ({}), useNavigate: () => () => {} };
});
vi.mock('../src/pages/device/panels/show.css', () => ({}));

const NONE: Said = { text: '', ask: '', options: '', face: 'instrument', emoji: '', color: 0xffffff, view: '', url: '' };
const op = (what: Exclude<ShowWhat, 'question'>, s: Partial<Said>) => {
  const input = { device: 'kitchen', ...showInput(what, { ...NONE, ...s }) };
  expect(findOp('screen_show')!.input.safeParse(input).success).toBe(true);
  return input;
};

describe('what SHOW asks', () => {
  it('a text, with its emoji and colour when they were given', () => {
    expect(op('text', { text: ' Dinner ' })).toEqual({ device: 'kitchen', what: 'text', value: 'Dinner' });
    expect(op('text', { emoji: '🍲', color: 0x00d000 })).toEqual({ device: 'kitchen', what: 'text', emoji: '🍲', color: '00d000' });
  });

  it('a device live, and an address, which is http unless it says otherwise', () => {
    expect(op('view', { view: 'cam/cam' })).toEqual({ device: 'kitchen', what: 'view', value: 'cam/cam' });
    expect(op('page', { url: '192.0.2.7:8080/x' })).toEqual({ device: 'kitchen', what: 'page', value: 'http://192.0.2.7:8080/x' });
    expect([addressOf('https://example.org'), addressOf('ftp://example.org'), addressOf('not an address'), addressOf(' ')]).toEqual(['https://example.org/', null, null, null]);
  });

  it('a face of the clock by its name', () => {
    expect(op('clock', { face: 'earth-phase' })).toEqual({ device: 'kitchen', what: 'clock', value: 'earth-phase' });
  });

  it('a question with answers to choose from, or one to type; the hub takes it as it is', () => {
    const one = (s: Partial<Said>) => askWidget({ ...NONE, ...s });
    expect(one({ ask: ' Dinner? ', options: 'Soup, Tacos,, Soup ' })).toEqual({ from: 'the hub', parts: [{ buttons: 'answer', ask: 'Dinner?', options: ['Soup', 'Tacos'] }] });
    expect(one({ ask: 'Dinner?', options: 'a,b,c,d,e' }).parts).toEqual([{ choice: 'answer', ask: 'Dinner?', options: ['a', 'b', 'c', 'd', 'e'] }]);
    expect(one({ ask: 'Why?' })).toEqual({ from: 'the hub', parts: [{ words: 'answer', ask: 'Why?' }] });
    for (const w of [one({ ask: 'Dinner?', options: 'Soup, Tacos' }), one({ ask: 'Why?' })]) {
      expect(checkWidget(w)).toHaveProperty('widget');
    }
  });

  it('an answer is one line, a file its name', () => {
    expect(['Soup', true, 3.14159, ['a', 'b'], [{ file: '/x/y.jpg', name: 'fridge.jpg', type: 'image/jpeg', size: 5 }], { x: 0.25, y: 0.75123 }].map(answerText)).toEqual(['Soup', 'yes', '3.142', 'a, b', 'fridge.jpg', 'x 0.25, y 0.7512']);
    expect(widgetName({ spec: { pages: [{ parts: [{ text: 'x' }, { words: 'a', ask: 'Why?' }] }] } })).toBe('Why?');
    expect(widgetName({ title: 'Quiz' })).toBe('Quiz');
  });

  it('waits for what is missing, in words', () => {
    expect(showWhy('question', { ...NONE, ask: 'Dinner?', options: 'Soup' })).toMatch(/two or more/);
    expect(SHOW_WHAT.map((w) => showWhy(w.what, NONE))).toEqual(['Type some words or an emoji first.', 'Type the question first.', null, 'Choose an instrument first.', 'Type an address first.']);
    expect(showWhy('text', { ...NONE, emoji: '🍲' })).toBeNull();
    expect(showWhy('page', { ...NONE, url: 'file:///etc' })).not.toBeNull();
  });
});

describe('the page of a screen', () => {
  let draw: (traits: Record<string, unknown>, what?: 'Lens' | 'Headline', mirror?: Record<string, unknown>) => string;
  beforeAll(async () => {
    (globalThis as { location?: unknown }).location ??= { protocol: 'http:', host: '127.0.0.1:7420', search: '' };
    const { queryClient } = await import('../src/runtime.ts');
    const { DISPLAY_PANEL } = await import('../src/pages/device/panels/display.tsx');
    const cap = CATALOG.capabilities.find((c) => c.name === 'fr.display')!;
    draw = (traits, what = 'Lens', mirror = {}) => {
      const inst: InstanceView = { name: 'screen', port: 1, cap: 'fr.display', cap_id: cap.id, v: '1.4', traits };
      const props = { detail: { device_id: 'aabbcc2b0002', alias: 'kitchen', presence: 'online', profile: 'browser' } as never, inst, cap, members: visibleMembers(cap, traits, null), mirror, instances: [inst] };
      return renderToString(createElement(QueryClientProvider, { client: queryClient }, createElement(DISPLAY_PANEL[what], props))).replace(/<!-- -->/g, '');
    };
  });

  it('a browser gets SHOW, and neither a snapshot nor a refresh', () => {
    const html = draw({ width: 1024, height: 700, page: true, ui: true });
    expect(html).toContain('data-show="screen"');
    expect(html).toContain('fr screen kitchen image picture.jpg');
    expect(html).toContain('data-action-of="screen.text"');
    for (const no of ['data-action="snapshot"', 'data-action-of="screen.show"', 'data-action-of="screen.hold"', 'screen.refresh', 'show_id']) {
      expect(html, no).not.toContain(no);
    }
  });

  it('a board keeps its own page', () => {
    const html = draw({ width: 240, height: 320, page: false, ui: true });
    expect(html).toContain('data-action="snapshot"');
    expect(html).not.toContain('data-show=');
    expect(html).not.toContain('data-action-of="screen.show"');
  });

  it('its row says what it shows', () => {
    expect(draw({ page: true }, 'Headline', { brightness: 255, showing: 'text', shown: 'Dinner' })).toMatch(/text<\/span> <span>Dinner/);
    expect(draw({ page: true }, 'Headline', { brightness: 255, showing: 2, shown: 'photo.jpg' })).toMatch(/image<\/span> <span>photo.jpg/);
    expect(draw({ page: true }, 'Headline', { showing: 'clock', shown: '' })).toContain('clock');
  });
});
