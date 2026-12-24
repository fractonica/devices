// A voice recorded by the app around the page (spec 13 §13.13): when it runs, when it is over, and an app from before
// `recording`, which says neither. In a browser: tools/widget-check.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { appRecorder, QUIET_MS } from '../src/widget/record.ts';

const said = (text: string, ms: number) => ({ type: 'audio/mp4', base64: Buffer.from(text).toString('base64'), ms });

describe('the app records', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  function app() {
    const asked: string[] = [];
    const voices = appRecorder((id, what) => asked.push(`${id} ${what}`));
    let how = 'asked';
    const one = voices.recorder().then(
      (r) => ((how = 'runs'), r),
      (e: Error) => ((how = e.message), null),
    );
    return { asked, voices, one, how: () => how };
  }

  it('counts from the moment it runs, however long the person was asked', async () => {
    const { asked, voices, one, how } = app();
    voices.tell(1, 'wait');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(how()).toBe('asked');
    voices.tell(1, 'runs');
    const r = (await one)!;
    await vi.advanceTimersByTimeAsync(3000);
    expect(Date.now() - r.since()!).toBe(3000);
    const got = r.stop();
    voices.give(1, said('words', 3100));
    const rec = await got;
    expect([rec.ms, rec.ending, await rec.blob.text()]).toEqual([3100, 'm4a', 'words']);
    expect(asked).toEqual(['1 start', '1 stop']);
  });

  it('is told when it ended by itself, and gets what there is', async () => {
    const { asked, voices, one } = app();
    voices.tell(1, 'runs');
    const r = (await one)!;
    let over = false;
    void r.over.then(() => (over = true));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(over).toBe(false);
    voices.tell(1, 'over');
    await vi.advanceTimersByTimeAsync(0);
    expect([over, asked]).toEqual([true, ['1 start']]); // the page asks for it
    const got = r.stop();
    voices.give(1, said('ten minutes', 600_000));
    expect((await got).ms).toBe(600_000);
  });

  it('a person who says no: it never ran', async () => {
    const { voices, one, how } = app();
    voices.tell(1, 'wait');
    await vi.advanceTimersByTimeAsync(5000);
    voices.give(1, null);
    expect(await one).toBeNull();
    expect(how()).toBe('The microphone did not open');
  });

  it('an app from before says nothing: it is taken to run, and a late no ends it', async () => {
    const { asked, voices, one, how } = app();
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
    expect(how()).toBe('asked');
    await vi.advanceTimersByTimeAsync(1);
    const r = (await one)!;
    expect(Date.now() - r.since()!).toBe(QUIET_MS);
    voices.give(1, null);
    await r.over;
    await expect(r.stop()).rejects.toThrow('The microphone did not open');
    expect(asked).toEqual(['1 start']);
  });

  it('an app that was slow to say so: the count goes back, and starts when it runs', async () => {
    const { voices, one } = app();
    await vi.advanceTimersByTimeAsync(400);
    const r = (await one)!;
    voices.tell(1, 'wait');
    expect(r.since()).toBeNull();
    await vi.advanceTimersByTimeAsync(4000);
    voices.tell(1, 'runs');
    expect(r.since()).toBe(Date.now());
  });

  it('a word it does not know, one of another recording, and one after it was dropped change nothing', async () => {
    const { asked, voices, one, how } = app();
    voices.tell(1, 'pause');
    voices.tell(7, 'runs');
    voices.give(7, null);
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
    expect(how()).toBe('asked');
    voices.tell(1, 'runs');
    (await one)!.drop();
    voices.tell(1, 'over');
    voices.give(1, null);
    expect(asked).toEqual(['1 start', '1 drop']);
  });

  it('an app that gives nothing back is not waited for longer than twenty seconds', async () => {
    const { voices, one } = app();
    voices.tell(1, 'runs');
    const got = (await one)!.stop();
    const check = expect(got).rejects.toThrow('Nothing was recorded');
    await vi.advanceTimersByTimeAsync(20_000);
    await check;
  });
});
