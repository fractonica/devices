// What runs a hub's apps (design apps-a2 D1). The app host (ops.ts, host.ts) does the same on every hub: uploads,
// releases, npm installs, settings, the check after a deploy and the rollback. Starting, stopping, the state and the
// log are the runner's: systemd's units where systemd is (runner-systemd.ts: the UNO Q, the Pi), else the hub's own
// child processes (runner-hub.ts: a Mac, a Linux machine without systemd).
import { existsSync } from 'node:fs';

import type { AppRunnerKind } from '@fractonica/protocol';

import type { AppRecord } from './host.ts';
import { HubRunner } from './runner-hub.ts';
import { SystemdRunner } from './runner-systemd.ts';

/** An app's state in systemd's words, on either runner (APP_STATES): active, activating, inactive, failed, missing. */
export interface RunState {
  state: string;
  sub_state: string;
  pid: number | null;
  memory_bytes: number | null;
  /** Times it was started again by itself since it was last started on purpose. */
  restarts: number | null;
}

/** A page of an app's log and the cursor after its last line (app_logs_wait). */
export interface LogPage {
  lines: string[];
  next: string;
}

export interface AppRunner {
  readonly kind: AppRunnerKind;
  /** The app's systemd unit, or null when this runner has none. */
  unit(name: string): string | null;
  /**
   * Makes the app run as its record says, with these variables: stopped when it is not enabled; else started when it
   * is not running, and started again when `restart` is set. The app's folder (`current`, `data`) is in place.
   */
  apply(name: string, rec: AppRecord, vars: readonly [string, string][], restart: boolean): Promise<void>;
  state(name: string): Promise<RunState>;
  /** The last `lines` lines of its log, oldest first. */
  logs(name: string, lines: number): Promise<string[]>;
  /**
   * The lines after `after` (at most `lines`: the latest of them), waiting up to `waitMs` for the first one; without
   * `after`, or with a cursor this runner no longer knows, the last `lines` lines at once.
   */
  logsAfter(name: string, after: string | undefined, lines: number, waitMs: number, signal?: AbortSignal): Promise<LogPage>;
  /** Stops the app and forgets it (its unit, its process). Its folder is the app host's to delete. */
  remove(name: string): Promise<void>;
  /**
   * At hub stop: stops what lives only while the hub does (the hub runner's processes; nothing under systemd).
   * `graceMs`: how long an app has after SIGTERM before SIGKILL.
   */
  stopAll(graceMs?: number): Promise<void>;
}

/** systemd runs this machine's services: Linux, booted with systemd (FR_APP_FAKE_SYSTEMD for tests). */
export function hasSystemd(): boolean {
  return process.env.FR_APP_FAKE_SYSTEMD === '1' || (process.platform === 'linux' && existsSync('/run/systemd/system'));
}

/** `systemd` where it is, else `hub`; FR_APP_RUNNER names one (tests, and a Linux machine whose systemd is not the hub's to use). */
export function runnerKind(): AppRunnerKind {
  const asked = process.env.FR_APP_RUNNER;
  if (asked === 'systemd' || asked === 'hub') {
    return asked;
  }
  return hasSystemd() ? 'systemd' : 'hub';
}

const runners: { systemd?: AppRunner; hub?: AppRunner } = {};

/** This hub process's runner: one of each kind at most, made on first use. */
export function appRunner(): AppRunner {
  const kind = runnerKind();
  return (runners[kind] ??= kind === 'systemd' ? new SystemdRunner() : new HubRunner());
}

/** At hub stop (main.ts), and after a test: the hub runner's apps are stopped; units keep running. */
export async function stopApps(graceMs?: number): Promise<void> {
  await Promise.all(Object.values(runners).map((r) => r.stopAll(graceMs)));
}
