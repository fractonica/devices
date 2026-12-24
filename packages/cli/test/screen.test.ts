// `fr screen` (design web-device-w1 D4): the words after what are a text, a file of this directory or an address, and
// what is printed. Nothing is sent: the kit is a fake.

import { resolve } from 'node:path';

import { Command } from 'commander';
import { describe, expect, it } from 'vitest';

import { findOp } from '@fractonica/protocol';

import type { CliKit } from '../src/kit.ts';
import { renderResult } from '../src/render.ts';
import { addScreenCommand, screenValue } from '../src/screen.ts';

/** What `fr screen <argv>` asks of the hub; it is the op's own input. */
async function asked(...argv: string[]): Promise<unknown> {
  let got: unknown;
  const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined });
  addScreenCommand(program, { run: (name: string, input: unknown) => (got = [name, input]) } as unknown as CliKit);
  for (const c of program.commands) {
    c.exitOverride().configureOutput({ writeErr: () => undefined });
  }
  await program.parseAsync(['screen', ...argv], { from: 'user' });
  const [name, input] = got as [string, unknown];
  expect(name).toBe('screen_show');
  expect(findOp('screen_show')!.input.safeParse(input).success).toBe(true);
  return input;
}

describe('fr screen', () => {
  it('a text needs no quotes', async () => {
    expect(await asked('kitchen', 'text', 'Dinner', 'is', 'ready', '--color', 'FFD000', '--emoji', '🍲', '--for', '60')).toEqual({ device: 'kitchen', what: 'text', value: 'Dinner is ready', color: 'FFD000', emoji: '🍲', for_s: 60 });
    expect(await asked('kitchen', 'text', '--emoji', '🍲')).toEqual({ device: 'kitchen', what: 'text', emoji: '🍲' });
    expect(await asked('kitchen', 'clock')).toEqual({ device: 'kitchen', what: 'clock' });
    expect(await asked('kitchen', 'clock', 'earth-phase')).toEqual({ device: 'kitchen', what: 'clock', value: 'earth-phase' });
  });

  it('a file is taken from this directory, a page may be an address', () => {
    const has = (p: string) => p === resolve('lights');
    expect(screenValue('image', ['my', 'photo.jpg'])).toEqual({ file: resolve('my photo.jpg') });
    expect(screenValue('sound', ['/a/b.wav'])).toEqual({ file: '/a/b.wav' });
    expect(screenValue('page', ['http://192.0.2.7:8080/x.html'], has)).toEqual({ value: 'http://192.0.2.7:8080/x.html' });
    expect(screenValue('page', ['lights.html'], has)).toEqual({ file: resolve('lights.html') });
    expect(screenValue('page', ['lights'], has)).toEqual({ file: resolve('lights') });
    expect(screenValue('page', ['example.org'], has)).toEqual({ value: 'example.org' });
    expect(screenValue('view', ['cam/cam'])).toEqual({ value: 'cam/cam' });
    expect(screenValue('view', [])).toEqual({});
  });

  it('refuses what is no thing to show, and a length that is none', async () => {
    await expect(asked('kitchen', 'photo', 'a.jpg')).rejects.toThrow(/text, image, video/);
    await expect(asked('kitchen', 'clock', '--for', 'soon')).rejects.toThrow(/seconds/);
  });

  it('says in one line what shows where', () => {
    const line = (data: object) => renderResult('screen_show', { ok: true, cursor: '', data }).out;
    expect(line({ device: 'aabbcc2b0002', alias: 'kitchen', instance: 'screen', what: 'image', shown: 'photo.jpg', show_id: 7 })).toBe('kitchen shows image: photo.jpg');
    expect(line({ device: 'aabbcc2b0002', alias: 'kitchen', instance: 'screen', what: 'clock', shown: 'clock' })).toBe('kitchen shows the clock');
  });
});
