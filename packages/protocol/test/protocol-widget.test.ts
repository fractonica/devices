// SCREEN-1 (design screen-s1 D5, ask-a1 D1-D6): the box of parts a widget is put together from, what is said of a wrong
// description, what an answer may be, how a quiz is judged, and the six ops at the end of the registry. What they do is
// the hub's (packages/hub/test/widget.test.ts); how a widget looks is the page's (tools/device-page-check.ts).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  answerProblem, answersOn, asksOf, checkWidget, CLOCK_FACES, judge, judgedOf, missingOf, OPS, type OpDef, PART_ASKS, PART_NAMES, partName, registryHashOf, registryInputsHashOf, HUB_EVENT_FIELDS, HUB_EVENT_TYPES, WIDGET_OPS, WIDGET_PARTS, widgetAsks, type WidgetPart, type WidgetSpec,
} from '../src/index.ts';

const good = (v: unknown): WidgetSpec => {
  const r = checkWidget(v);
  if ('problems' in r) {
    throw new Error(JSON.stringify(r.problems));
  }
  return r.widget;
};
const wrong = (v: unknown): string[] => {
  const r = checkWidget(v);
  return 'problems' in r ? r.problems.map((p) => `${p.at}: ${p.why}`) : [];
};
const part = (p: WidgetPart): WidgetPart => good({ parts: [p] }).pages![0]!.parts[0]!;

describe('the box of parts', () => {
  it('every part has its example, and the example is one', () => {
    expect(Object.keys(WIDGET_PARTS).sort()).toEqual([...PART_NAMES].sort());
    for (const n of PART_NAMES) {
      const { example, says } = WIDGET_PARTS[n];
      expect(wrong({ parts: [example] }), n).toEqual([]);
      expect(partName(example), n).toBe(n);
      expect(says.length, n).toBeLessThan(140);
    }
  });

  it('a part that has two names is what asks: a picture to tap is no picture to look at', () => {
    expect(partName({ image: '/a.jpg', point: 'leak' })).toBe('point');
    expect(partName({ text: 'x', title: 'y' })).toBe('title');
    expect(partName({ nothing: 1 })).toBeNull();
    expect(PART_NAMES.filter((n) => PART_ASKS[n])).toEqual(['choice', 'words', 'number', 'scale', 'switch', 'order', 'photo', 'film', 'audio', 'file', 'point', 'sketch', 'buttons']);
  });
});

describe('a wrong description', () => {
  it('is told every mistake with its place, and what is right', () => {
    const said = wrong({ pages: [{ parts: [{ choice: 'cook', options: ['Soup'] }, { chose: 'x' }] }, { parts: [{ text: 7 }], if: { drink: 'Tea' } }] });
    expect(said).toHaveLength(3);
    expect(said[0]).toMatch(/^pages\[0\]\.parts\[0\]\.options: at least 2 \(choice, like \{"choice":"cook"/);
    expect(said[1]).toMatch(/^pages\[0\]\.parts\[1\]: "chose" is no part: there is choice, words,/);
    expect(said[2]).toMatch(/^pages\[1\]\.parts\[0\]\.text: /);
    expect(wrong({ parts: [{ words: 'a', askk: 'x' }] })[0]).toMatch(/^parts\[0\]: has no field "askk" \(words, /);
    expect(wrong({ parts: [], x: 1 }).length).toBe(2);
    expect(wrong({})).toEqual(['the widget: has one of parts (a list of parts), pages (each with parts) and html (a page of your own)']);
    expect(wrong({ html: '<p>', quiz: 'end' })).toEqual(['quiz: is for parts: a page of your own judges itself']);
  });

  it('names twice, a page that waits for a later answer, a right one that is no option', () => {
    expect(wrong({ parts: [{ words: 'a' }, { number: 'a' }] })).toEqual(['parts: two parts are named "a": each answer has a name of its own']);
    expect(wrong({ pages: [{ parts: [{ text: 'x' }], if: { b: 1 } }, { parts: [{ number: 'b' }] }] })).toEqual(['pages[0].if: "b" is asked on no page before this one']);
    expect(wrong({ parts: [{ choice: 'a', options: ['x', 'y'], right: 'z' }] })).toEqual(['parts[0].right: "z" is not among the options']);
    expect(wrong({ parts: [{ choice: 'a', options: ['x', 'y'], right: ['x', 'y'] }] })).toEqual(['parts[0].right: several right ones go with "many": true']);
    expect(wrong({ parts: [{ order: 'a', items: ['x', 'y'], right: ['x', 'z'] }] })).toEqual(['parts[0].right: has to be the items, in their right order']);
    expect(wrong({ parts: [{ scale: 'a', min: 5, max: 1 }] })).toEqual(['parts[0].max: has to be more than min']);
    expect(wrong({ parts: [{ number: 'a', min: 1, max: 3, start: 9 }] })).toEqual(['parts[0].start: lies outside min and max']);
    expect(wrong({ parts: [{ row: [{ text: 'a' }, { row: [{ text: 'b' }, { text: 'c' }] }] }] })).toEqual(['parts[0].row[1].row: a row stands in no row']);
  });

  it('a chart that would lie: series of other lengths, a fifth series, parts of nothing', () => {
    const chart = (c: object) => wrong({ parts: [c] });
    expect(chart({ chart: 'lines', series: [{ name: 'a', values: [1, 2] }, { name: 'b', values: [1] }] })).toEqual(['parts[0].series: every series has as many values as the others']);
    expect(chart({ chart: 'lines', across: ['a'], values: [1, 2] })).toEqual(['parts[0].across: has 1 for 2 values']);
    expect(chart({ chart: 'lines', series: Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, values: [1] })) })[0]).toContain('at most 4: more cannot be told apart');
    expect(chart({ chart: 'dots', series: [{ name: 'a', values: [1] }] })).toEqual(['parts[0].series: dots have points: [[across, up], …]']);
    expect(chart({ chart: 'parts', across: ['a', 'b'], values: [1, -2] })).toEqual(['parts[0].values: a part is a number, 0 or more']);
    expect(chart({ chart: 'bars' })).toEqual(['parts[0].series: one of series and values']);
  });
});

describe('answers', () => {
  it('each part takes its own kind and no other', () => {
    const says = (p: WidgetPart, v: unknown) => answerProblem(part(p), v);
    const cook = { choice: 'cook', options: ['Soup', { name: 'Tacos', text: 'with fish' }] };
    expect(says(cook, 'Tacos')).toBeNull();
    expect(says(cook, 'Rice')).toBe('one of the options');
    expect(says({ ...cook, other: true }, 'Rice')).toBeNull();
    expect(says({ ...cook, many: true }, ['Soup', 'Tacos'])).toBeNull();
    expect(says({ ...cook, many: true }, ['Soup', 'Soup'])).toBe('a list of the options');
    expect(says({ words: 'w' }, 'x'.repeat(10_001))).toBe('a text of at most 10000 characters');
    expect(says({ number: 'n', min: 1, max: 12 }, 13)).toBe('a number from 1 to 12');
    expect(says({ number: 'n' }, Number.NaN)).toBe('a number');
    expect(says({ scale: 's' }, 5)).toBeNull(); // 1 to 5, when nothing is said
    expect(says({ scale: 's' }, 0)).toBe('a number from 1 to 5');
    expect(says({ switch: 's' }, 'yes')).toBe('true or false');
    expect(says({ order: 'o', items: ['a', 'b'] }, ['b', 'a'])).toBeNull();
    expect(says({ order: 'o', items: ['a', 'b'] }, ['b', 'b'])).toBe('the items, each once');
    expect(says({ point: 'p', image: '/a.jpg' }, { x: 0.5, y: 1.2 })).toBe('{ x, y }, 0 to 1');
    expect(says({ photo: 'p' }, [{ file: 'a' }, { file: 'b' }])).toBe('files that were sent first');
    expect(says({ photo: 'p', many: true }, [{ file: 'a' }, { file: 'b' }])).toBeNull();
  });

  it('a page is on or off by what was said before it, and one that went off keeps nothing', () => {
    const w = good({
      pages: [
        { parts: [{ choice: 'cook', options: ['Soup', 'Tacos'], other: true }] },
        { if: { cook: 'Tacos' }, parts: [{ switch: 'fish' }] },
        { if: { cook: 'Something else' }, parts: [{ words: 'shop' }] },
        { if: { cook: ['Soup', 'Tacos'] }, parts: [{ number: 'n' }, { words: 'note', optional: true }] },
      ],
    });
    expect(missingOf(w, {})).toEqual(['cook']);
    expect(missingOf(w, { cook: 'Tacos' })).toEqual(['fish', 'n']);
    expect(missingOf(w, { cook: 'Pizza', fish: true })).toEqual(['shop']);
    expect(answersOn(w, { cook: 'Pizza', fish: true, shop: 'yeast', n: 2 })).toEqual({ cook: 'Pizza', shop: 'yeast' });
    expect(widgetAsks(w)).toBe(true);
    expect(widgetAsks(good({ parts: [{ text: 'x' }] }))).toBe(false);
    expect(widgetAsks(good({ html: '<p>x</p>' }))).toBe(true);
  });

  it('a quiz: capitals and spaces do not count, several right ones all do', () => {
    const w = good({ parts: [{ row: [{ words: 'a', right: ['Ganymede', 'Jupiter III'] }, { number: 'b', right: 2 }] }, { choice: 'c', options: ['x', 'y', 'z'], many: true, right: ['z', 'x'] }, { words: 'd' }] });
    expect(judgedOf(w)).toEqual(['a', 'b', 'c']);
    const p = asksOf(w);
    expect(judge(p.get('a')!, '  jupiter  iii ')).toBe(true);
    expect(judge(p.get('a')!, 'Io')).toBe(false);
    expect(judge(p.get('b')!, 2)).toBe(true);
    expect(judge(p.get('c')!, ['x', 'z'])).toBe(true);
    expect(judge(p.get('c')!, ['x'])).toBe(false);
    expect(judge(p.get('d')!, 'x')).toBeNull();
  });
});

describe('the widget ops', () => {
  it('are six, and closed to clients of the LAN: they name files of the hub\'s machine', () => {
    const ops = OPS.filter((o) => !/^device_app_|^folder_list$/.test(o.name)); // they came after them (protocol-device-app.test.ts)
    expect(ops).toHaveLength(183);
    expect(ops.slice(-6)).toEqual([...WIDGET_OPS]);
    expect(WIDGET_OPS.map((o) => `${o.kind} ${o.tier} ${o.target} fr ${o.cli.path.join(' ')}`)).toEqual([
      'command mutate device fr widget show', 'wait read hub fr widget wait', 'query read hub fr widget get', 'query read hub fr widget ls', 'command mutate hub fr widget end', 'command mutate hub fr widget rm',
    ]);
    for (const o of WIDGET_OPS as readonly OpDef[]) {
      expect(o.lan, o.name).toBeUndefined();
      expect(o.summary.length, o.name).toBeLessThanOrEqual(1000);
      expect(() => z.toJSONSchema(o.input, { io: 'input' })).not.toThrow();
      expect(() => z.toJSONSchema(o.output!, { io: 'output' })).not.toThrow();
    }
    expect(CLOCK_FACES).toEqual(['instrument', 'reading', 'earth-phase']);
    expect([registryInputsHashOf(ops), registryHashOf(ops)]).toEqual(['0b4dd28bcb72', 'a48e8d24e41c']);
  });

  it('a widget\'s event says how it stands and nothing of what was answered', () => {
    expect(HUB_EVENT_TYPES.at(-1)).toBe('widget.state');
    const f = { widget: 'w_0a1b2c3d', instance: 'screen', state: 'answered' };
    expect(HUB_EVENT_FIELDS['widget.state'].safeParse(f).success).toBe(true);
    expect(Object.keys((HUB_EVENT_FIELDS['widget.state'] as z.ZodObject).shape).sort()).toEqual(['instance', 'state', 'widget']);
  });
});
