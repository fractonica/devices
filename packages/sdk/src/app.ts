// @fractonica/sdk/app (design apps-a2 D5): the start every hub app repeats. A hub app is a Node program the hub runs
// (`fr app deploy`) or a person runs from its folder (`fr app dev`); either way it is given the same variables, and
// startApp() turns them into a connected hub and the app's own port and data folder.
//
//   import { startApp } from '@fractonica/sdk/app';
//   const app = await startApp();                      // connected; link trouble is logged; SIGTERM closes it
//   server.listen(app.port);                           // a web app's port
//   const file = join(app.dataDir, 'state.json');      // the only place it may write
//   app.onStop(() => server.close());
//
// Node only (it reads the environment, the manifest and signals): browsers and other clients use connect().

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { connect } from './index.ts';
import type { ConnectOptions, Hub, Registry } from './types.ts';

/** What the hub gives an app in its environment (apps/README.md). */
export interface AppEnv {
  /** FR_APP: the app's name on the hub. */
  name: string;
  /** FR_HUB_URL: the hub's `/app` endpoint. */
  hubUrl: string;
  /** FR_APP_TOKEN: opens `/app`. */
  token: string;
  /** DATA_DIR: its own folder, kept across deploys. */
  dataDir: string;
  /** PORT: a web app's port; null for a worker. */
  port: number | null;
  /** NODE_ENV is `development` under `fr app dev`. */
  dev: boolean;
}

/** The variables are not there: the program was not started by a hub or by `fr app dev`. */
export class AppEnvError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(
      `this is a Fractonica hub app: the hub gives it ${missing.join(', ')}, and ${missing.length > 1 ? 'they are' : 'it is'} not set. Run it with \`fr app dev\` in its folder, or put it on a hub with \`fr app deploy\`.`,
    );
    this.name = 'AppEnvError';
    this.missing = missing;
  }
}

/** Reads the hub's variables; throws AppEnvError naming the ones that are missing. */
export function appEnv(env: Record<string, string | undefined> = process.env): AppEnv {
  const missing = ['FR_HUB_URL', 'FR_APP_TOKEN', 'DATA_DIR'].filter((k) => !env[k]);
  if (missing.length > 0) {
    throw new AppEnvError(missing);
  }
  const port = env.PORT ? Number(env.PORT) : null;
  if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) {
    throw new Error(`PORT is ${JSON.stringify(env.PORT)}, not a port number`);
  }
  return { name: env.FR_APP || 'app', hubUrl: env.FR_HUB_URL!, token: env.FR_APP_TOKEN!, dataDir: env.DATA_DIR!, port, dev: env.NODE_ENV === 'development' };
}

export interface App<R extends Registry = Registry> extends AppEnv {
  /** The connected hub: devices, commands, events, streams. */
  hub: Hub<R>;
  /** `version` of the fractonica.app.json in the folder it runs in; null without one. */
  version: string | null;
  /** Runs `fn` when the app is stopped (SIGTERM from the hub, Ctrl-C under `fr app dev`), last added first. */
  onStop(fn: () => void | Promise<void>): void;
  /** Stops it now: the onStop functions, the hub connection, then the process exits with `code` (default 0). */
  stop(code?: number): Promise<never>;
}

export interface StartAppOptions<R extends Registry = Registry> extends Omit<ConnectOptions<R>, 'url' | 'token'> {
  /** Where link trouble is logged (default console.error). */
  log?: (line: string) => void;
  /** Stop on SIGTERM and SIGINT (default true). */
  signals?: boolean;
  /** An onStop function still running after this long does not hold the exit (default 5000). */
  stopTimeoutMs?: number;
}

function manifestVersion(): string | null {
  try {
    const m = JSON.parse(readFileSync(join(process.cwd(), 'fractonica.app.json'), 'utf8')) as { version?: unknown };
    return typeof m.version === 'string' ? m.version : null;
  } catch {
    return null;
  }
}

/**
 * Starts a hub app: reads the hub's variables, connects, logs link trouble and stops cleanly on SIGTERM and SIGINT.
 * Started without the variables (plain `node server.mjs`), it says how to run it and exits 78. Rejects with HubError
 * when the hub does not answer (the hub's runner then starts the app again).
 */
export async function startApp<R extends Registry = Registry>(opts: StartAppOptions<R> = {}): Promise<App<R>> {
  const { log = (line: string) => console.error(line), signals = true, stopTimeoutMs = 5000, ...connectOpts } = opts;
  let env: AppEnv;
  try {
    env = appEnv();
  } catch (e) {
    if (e instanceof AppEnvError) {
      process.stderr.write(`${e.message}\n`);
      process.exit(78);
    }
    throw e;
  }
  mkdirSync(env.dataDir, { recursive: true });
  const hub = await connect<R>({ ...(connectOpts as ConnectOptions<R>), url: env.hubUrl, token: env.token });
  // Set when the app itself closes the connection: that is not link trouble.
  let closing = false;
  hub.on('error', (e) => log(`hub: ${e.message ?? String(e)}`));
  hub.on('disconnected', (d) => {
    if (!closing) {
      log(`hub: disconnected (${d.code}${d.reason ? ` ${d.reason}` : ''}); connecting again`);
    }
  });
  hub.on('connected', (c) => {
    if (c.reconnect) {
      log('hub: connected again');
    }
  });
  hub.on('gap', () => log('hub: events were lost while disconnected'));

  const stops: (() => void | Promise<void>)[] = [];
  let stopping: Promise<never> | null = null;
  const stop = (code = 0): Promise<never> =>
    (stopping ??= (async () => {
      const timer = setTimeout(() => process.exit(code), stopTimeoutMs);
      for (const fn of stops.reverse()) {
        try {
          await fn();
        } catch (e) {
          log(`stop: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      closing = true;
      hub.close();
      clearTimeout(timer);
      process.exit(code);
    })());
  if (signals) {
    process.on('SIGTERM', () => void stop(0));
    process.on('SIGINT', () => void stop(0));
  }
  return { ...env, hub, version: manifestVersion(), onStop: (fn) => void stops.push(fn), stop };
}
