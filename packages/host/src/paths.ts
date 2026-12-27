import { homedir } from 'node:os';
import { join } from 'node:path';

/** All hub state lives under ~/.fractonica (override with FR_HOME, e.g. for tests). */
export function frHome(): string {
  return process.env.FR_HOME || join(homedir(), '.fractonica');
}

export const paths = {
  home: () => frHome(),
  lock: () => join(frHome(), 'hub.lock'),
  log: () => join(frHome(), 'hub.log'),
  db: () => join(frHome(), 'hub.db'),
  secrets: () => join(frHome(), 'secrets.json'),
  config: () => join(frHome(), 'config.json'),
  artifacts: () => join(frHome(), 'artifacts'),
  /** The record store (design unify-u1 D2): records.db, blobs/, thumbs/. */
  records: () => join(frHome(), 'records'),
  /** The certificates of the client port's https (design web-device-w1 §2): one file a host name, with its key. */
  https: () => join(frHome(), 'https'),
  /** What each screen that is a page shows (design web-device-w1 D4): a folder a device, the file it gets among them. */
  screens: () => join(frHome(), 'screens'),
  /** What screens asked (design screen-s1 D5): a folder a widget, with its answers and the files among them. */
  widgets: () => join(frHome(), 'widgets'),
  /** The apps on devices (design device-apps-d1): which runs where, how each is set, and the photos made smaller for Slide Show. */
  deviceApps: () => join(frHome(), 'device-apps'),
  pytoolsVenv: () => join(frHome(), 'pytools'),
  idfEnvCache: (commit: string) => join(frHome(), `idf-env-${commit.slice(0, 12)}.json`),
  shim: () => join(homedir(), '.local', 'bin', 'fr'),
};

export function expandHome(p: string): string {
  return p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}
