// `fr screen <device> <what> [value…]` (design web-device-w1 D4): anything on a screen that is a page (a browser paired
// as a device). The op screen_show, written here so a text needs no quotes, a file may be relative to this directory,
// and one word stands for all of them:
//   fr screen kitchen text Dinner is ready --color FFD000 --emoji 🍲
//   fr screen kitchen image photo.jpg          fr screen kitchen view cam-esp32-2/cam
//   fr screen kitchen page ./lights.html       fr screen kitchen page http://192.0.2.7:8080
//   fr screen kitchen entry <record id>        fr screen kitchen clock earth-phase

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { Argument, type Command, InvalidArgumentError } from 'commander';

import { type OpName, SCREEN_FILES, SCREEN_FOR_MAX_S, SCREEN_WHAT, type ScreenWhat } from '@fractonica/protocol';

import type { CliKit } from './kit.ts';

/** The op whose command is written here: program.ts generates none for it. */
export const SCREEN_CLI_OPS: readonly OpName[] = ['screen_show'];

/** The op's `value` or `file` for the words after `what`; undefined: none. */
export function screenValue(what: ScreenWhat, words: readonly string[], has: (path: string) => boolean = existsSync): { value?: string; file?: string } {
  const said = words.join(' ');
  if (!said) {
    return {};
  }
  if ((SCREEN_FILES as readonly string[]).includes(what)) {
    return { file: resolve(said) };
  }
  // A page is a file of this directory, or an address.
  return what === 'page' && !/^https?:\/\//i.test(said) && (has(resolve(said)) || /\.html?$/i.test(said)) ? { file: resolve(said) } : { value: said };
}

const seconds = (v: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > SCREEN_FOR_MAX_S || v.trim() === '') {
    throw new InvalidArgumentError(`seconds, 0..${SCREEN_FOR_MAX_S}`);
  }
  return n;
};

export function addScreenCommand(program: Command, kit: CliKit): void {
  program
    .command('screen')
    .description('Show something on a screen that is a page, a browser or a phone (screen_show): a text, a picture, a film, a sound, another device live, a page, a Feed entry, or the clock')
    .argument('<device>', 'the device: an alias, id:<12hex> or any selector that matches exactly one device')
    .addArgument(new Argument('<what>', 'what to show').choices(SCREEN_WHAT))
    .argument('[value...]', 'text: the words; image, video, sound: a file; view: <device>/<instance>; page: a file or an address; entry: the record id; clock: a face (instrument, reading, earth-phase)')
    .option('--color <rrggbb>', 'text: its colour, six hex digits')
    .option('--emoji <emoji>', 'text: one emoji above it, or alone')
    .option('--for <seconds>', 'then the clock comes back (default: until the next)', seconds)
    .option('--instance <name>', "the fr.display instance (default: the device's only page)")
    .action((device: string, what: ScreenWhat, words: string[], opts: { color?: string; emoji?: string; for?: number; instance?: string }) =>
      kit.run('screen_show', {
        device,
        what,
        ...screenValue(what, words),
        ...(opts.color !== undefined ? { color: opts.color } : {}),
        ...(opts.emoji !== undefined ? { emoji: opts.emoji } : {}),
        ...(opts.for !== undefined ? { for_s: opts.for } : {}),
        ...(opts.instance !== undefined ? { instance: opts.instance } : {}),
      }),
    );
}
