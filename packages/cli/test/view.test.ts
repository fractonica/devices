// `fr view` (design phone-p1 D11): which program opens a window where, and what is printed. No window is opened here:
// the program run is a fake.

import { describe, expect, it, vi } from 'vitest';

const answer = vi.hoisted(() => ({ calls: [] as unknown[][], walls: 0 }));
vi.mock('../src/client.ts', async (original) => ({
  ...(await original<typeof import('../src/client.ts')>()),
  hubCall: async (...a: unknown[]) => {
    answer.calls.push(a);
    const input = a[1] as { device: string; instances?: string[] };
    if (input.device === 'nobody') {
      return { ok: false, error: { code: 'NOT_FOUND', message: 'no device' } };
    }
    return {
      ok: true,
      data: {
        views: (input.instances ?? ['back', 'front']).map((i) => ({ device: 'a0b1c2d3e4f5', alias: 'iphone', instance: i, cap: 'fr.camera', url: `http://127.0.0.1:7420/#/view/iphone/${i}` })),
        walls: answer.walls,
      },
    };
  },
}));

const { Command } = await import('commander');
const { addViewCommand, opener, renderViews } = await import('../src/view.ts');

const URL_ = 'http://127.0.0.1:7420/#/view/iphone/back';

/** Runs `fr view <argv>`: the programs it would run, what it prints, its exit code. */
async function view(argv: string[], json = false) {
  const ran: [string, string[]][] = [];
  const out: { code: number; text: string; emitted: unknown } = { code: -1, text: '', emitted: undefined };
  const kit = {
    json: () => json,
    emit: (r: { ok: boolean }) => Object.assign(out, { code: r.ok ? 0 : 1, emitted: r }),
    exit: (code: number, text: string) => Object.assign(out, { code, text }),
  };
  const program = new Command().exitOverride();
  addViewCommand(program, kit as never, (file, args) => ran.push([file, args]));
  answer.calls = [];
  await program.parseAsync(['view', ...argv], { from: 'user' });
  return { ran, ...out, call: answer.calls[0] };
}

describe('fr view', () => {
  it('opens a page as a window with a browser of Chrome\'s family, else in the default browser', () => {
    expect(opener(URL_, 'darwin', (p) => p === '/Applications/Google Chrome.app', '/h')).toEqual({ file: '/usr/bin/open', args: ['-na', '/Applications/Google Chrome.app', '--args', `--app=${URL_}`], window: true });
    expect(opener(URL_, 'darwin', (p) => p === '/h/Applications/Chromium.app', '/h').args[1]).toBe('/h/Applications/Chromium.app');
    expect(opener(URL_, 'darwin', () => false, '/h')).toEqual({ file: '/usr/bin/open', args: [URL_], window: false });
    expect(opener(URL_, 'linux', (p) => p === '/usr/bin/chromium', '/h')).toEqual({ file: '/usr/bin/chromium', args: [`--app=${URL_}`], window: true });
    expect(opener(URL_, 'linux', () => false, '/h')).toEqual({ file: 'xdg-open', args: [URL_], window: false });
    expect(opener(URL_, 'win32', () => false, '/h').file).toBe('cmd');
  });

  it('one window an instrument; the device\'s cameras when none is named', async () => {
    const two = await view(['iphone']);
    expect(two.call!.slice(0, 2)).toEqual(['view_open', { device: 'iphone', wall: false }]);
    expect(two.ran).toHaveLength(2);
    expect(two.ran.map(([, args]) => args.at(-1)!.endsWith('/back') || args.at(-1)!.endsWith('/front'))).toEqual([true, true]);
    expect(two).toMatchObject({ code: 0, text: 'iphone back  http://127.0.0.1:7420/#/view/iphone/back\niphone front  http://127.0.0.1:7420/#/view/iphone/front\n' });
    const mic = await view(['iphone', 'mic', 'imu']);
    expect(mic.call![1]).toEqual({ device: 'iphone', instances: ['mic', 'imu'], wall: false });
    expect(mic.ran).toHaveLength(2);
  });

  it('--print and --wall open nothing here; --wall says when no wall is open; a refusal is said', async () => {
    expect((await view(['iphone', 'back', '--print'])).ran).toEqual([]);
    const none = await view(['iphone', 'back', '--wall']);
    expect(none.ran).toEqual([]);
    expect(none.call![1]).toMatchObject({ wall: true });
    expect(none.text).toContain('no wall is open');
    answer.walls = 1;
    expect((await view(['iphone', 'back', '--wall'])).text).toMatch(/on 1 wall\n$/);
    answer.walls = 0;
    expect((await view(['iphone', '--print'], true)).emitted).toMatchObject({ ok: true, data: { views: [{}, {}] } });
    const no = await view(['nobody']);
    expect(no).toMatchObject({ code: 1, ran: [], emitted: { ok: false } });
    expect(renderViews({ views: [], walls: 2 }, 'wall')).toBe('on 2 walls\n');
  });
});
