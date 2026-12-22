// `fr view <device> [instances...]` (design phone-p1 D11): a device's instruments, each live in a window of its own on
// this computer. The op view_open answers the addresses; they are opened here, since a window belongs to the computer
// the command was typed at, not to the hub. Chrome (or another browser of its family) opens a page as a window without
// tabs or an address bar (`--app=`); without one the default browser opens a tab. --wall puts them on the walls open in
// the dashboard instead, --print only prints the addresses.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { Command } from 'commander';

import type { OpName, ViewOpen } from '@fractonica/protocol';

import { hubCall } from './client.ts';
import type { CliKit } from './kit.ts';

export const VIEW_CLI_OPS: readonly OpName[] = ['view_open'];

/** One program run, detached: it must not hold the command, or die with it. */
export type Run = (file: string, args: string[]) => void;

const BROWSERS = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'];

/** How this computer opens `url` as a window: the program and its arguments. */
export function opener(url: string, os: NodeJS.Platform = process.platform, has: (path: string) => boolean = existsSync, home: string = homedir()): { file: string; args: string[]; window: boolean } {
  if (os === 'darwin') {
    for (const name of BROWSERS) {
      for (const dir of ['/Applications', join(home, 'Applications')]) {
        const app = join(dir, `${name}.app`);
        if (has(app)) {
          // -n: a running browser takes the arguments too (it hands them to the one that runs, and ends).
          return { file: '/usr/bin/open', args: ['-na', app, '--args', `--app=${url}`], window: true };
        }
      }
    }
    return { file: '/usr/bin/open', args: [url], window: false };
  }
  if (os === 'win32') {
    return { file: 'cmd', args: ['/c', 'start', '', url], window: false };
  }
  for (const path of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (has(path)) {
      return { file: path, args: [`--app=${url}`], window: true };
    }
  }
  return { file: 'xdg-open', args: [url], window: false };
}

const detached: Run = (file, args) => {
  const p = spawn(file, args, { detached: true, stdio: 'ignore' });
  p.on('error', () => undefined);
  p.unref();
};

/** The lines `fr view` prints. */
export function renderViews(v: ViewOpen, how: 'window' | 'tab' | 'wall' | 'print'): string {
  const lines = v.views.map((x) => `${x.alias} ${x.instance}  ${x.url}`);
  if (how === 'wall') {
    lines.push(v.walls > 0 ? `on ${v.walls} wall${v.walls === 1 ? '' : 's'}` : 'no wall is open: open the dashboard at /#/wall, or leave out --wall for a window here');
  }
  return `${lines.join('\n')}\n`;
}

export function addViewCommand(program: Command, kit: CliKit, run: Run = detached): void {
  program
    .command('view')
    .description("Show a device's instruments live, each in a window of its own on this computer (view_open): `fr view iphone back mic`")
    .argument('<device>', 'the device: an alias, id:<12hex> or any selector that matches exactly one device')
    .argument('[instances...]', "the device's instances, e.g. back front mic imu (default: its cameras)")
    .option('--wall', "put them on the walls open in this hub's dashboard instead of in windows here")
    .option('--print', 'only print their addresses')
    .action(async (device: string, instances: string[], opts: { wall?: boolean; print?: boolean }) => {
      const r = await hubCall('view_open', { device, ...(instances.length ? { instances } : {}), wall: opts.wall === true }, 10_000);
      if (!r.ok) {
        return kit.emit(r, 'view_open');
      }
      const v = r.data as ViewOpen;
      let how: 'window' | 'tab' | 'wall' | 'print' = opts.wall ? 'wall' : 'print';
      if (!opts.wall && !opts.print) {
        for (const x of v.views) {
          const o = opener(x.url);
          how = o.window ? 'window' : 'tab';
          run(o.file, o.args);
        }
      }
      return kit.json() ? kit.emit(r, 'view_open') : kit.exit(0, renderViews(v, how));
    });
}
