// The systemd runner (design uno-q-services, UNOQ-2; apps-a2 D1): each app is a unit, `fr-app-<name>.service`, its
// log the journal, its state systemd's. A unit outlives a hub restart and is read-only to everything but its DATA_DIR.
// `qonu-dash`'s SERVICES page and `qonu-web` read these units, so their names and layout stay as they were.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type AppRecord, type CmdResult, appDir, run } from './host.ts';
import type { AppRunner, LogPage, RunState } from './runner.ts';

/** Where unit files go; tests point it elsewhere. */
export function unitDir(): string {
  return process.env.FR_APP_UNIT_DIR || '/etc/systemd/system';
}

export function unitName(name: string): string {
  return `fr-app-${name}.service`;
}

const fake = () => process.env.FR_APP_FAKE_SYSTEMD === '1';

/** The start command for `sh -c`, inside systemd's own quoting: % and $ and \ and " escaped. */
function unitQuote(cmd: string): string {
  return `"${cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;
}

export function unitText(name: string, rec: AppRecord): string {
  const dir = appDir(name);
  const what = rec.description ? `: ${rec.description.replace(/[\r\n]/g, ' ')}` : '';
  return `# Written by the Fractonica hub (app ${name}); app_deploy rewrites it, app_remove deletes it.
[Unit]
Description=Fractonica app ${name}${what}
After=fractonica-hub.service network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${dir}/current
EnvironmentFile=${dir}/env
ExecStart=/bin/sh -c ${unitQuote(`exec ${rec.start}`)}
Restart=always
RestartSec=3
# Its own folder is read-only to it; DATA_DIR is where it writes.
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=${dir}/data

[Install]
WantedBy=multi-user.target
`;
}

export function writeUnit(name: string, rec: AppRecord): boolean {
  const file = join(unitDir(), unitName(name));
  const text = unitText(name, rec);
  if (existsSync(file) && readFileSync(file, 'utf8') === text) {
    return false;
  }
  mkdirSync(unitDir(), { recursive: true });
  writeFileSync(file, text, { mode: 0o644 });
  return true;
}

export function removeUnit(name: string): void {
  rmSync(join(unitDir(), unitName(name)), { force: true });
}

export async function systemctl(...args: string[]): Promise<CmdResult> {
  if (fake()) {
    return { code: 0, out: '' };
  }
  return run('systemctl', args);
}

export async function unitState(name: string): Promise<RunState> {
  if (fake()) {
    return { state: 'active', sub_state: 'running', pid: 1, memory_bytes: 1 << 20, restarts: 0 };
  }
  const r = await systemctl('show', '-p', 'LoadState,ActiveState,SubState,MainPID,MemoryCurrent,NRestarts', unitName(name));
  const kv = new Map(r.out.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as [string, string]));
  const num = (k: string) => {
    const v = Number(kv.get(k));
    return Number.isFinite(v) && v > 0 && v < 2 ** 53 ? v : null;
  };
  const loaded = kv.get('LoadState') === 'loaded';
  return {
    state: loaded ? (kv.get('ActiveState') ?? 'inactive') : 'missing',
    sub_state: kv.get('SubState') ?? '',
    pid: num('MainPID'),
    memory_bytes: num('MemoryCurrent'),
    restarts: kv.has('NRestarts') ? Number(kv.get('NRestarts')) || 0 : null,
  };
}

export async function journal(name: string, lines: number): Promise<string[]> {
  if (fake()) {
    return [];
  }
  const r = await run('journalctl', ['-u', unitName(name), '-n', String(lines), '--no-pager', '-o', 'short-iso']);
  return r.out.split('\n').filter((l) => l.length > 0 && !l.startsWith('-- '));
}

/** A journal cursor as journalctl prints it (`s=…;i=…;b=…;m=…;t=…;x=…`); anything else is not passed to it. */
const JOURNAL_CURSOR_RE = /^[A-Za-z0-9=;_-]{8,400}$/;

/** No line of this unit has been seen yet: the next call reads from the journal's latest lines again. */
export const NO_CURSOR = '-';

/**
 * journalctl's `-o short-iso --show-cursor` output: the entries, then `-- cursor: <cursor>` after the last one (no
 * such line when there was no entry). Other `-- ` lines (`-- No entries --`, a boot marker) are dropped.
 */
export function parseJournalPage(out: string): { lines: string[]; cursor: string | null } {
  const lines: string[] = [];
  let cursor: string | null = null;
  for (const l of out.split('\n')) {
    const m = /^-- cursor: (\S+)\s*$/.exec(l);
    if (m) {
      cursor = m[1]!;
    } else if (l.length > 0 && !l.startsWith('-- ')) {
      lines.push(l);
    }
  }
  return { lines, cursor };
}

async function journalAfter(name: string, after: string | null, lines: number): Promise<{ lines: string[]; cursor: string | null }> {
  const args = ['-u', unitName(name), '-n', String(lines), '--no-pager', '-o', 'short-iso', '--show-cursor'];
  if (after) {
    args.push(`--after-cursor=${after}`);
  }
  const r = await run('journalctl', args);
  if (r.code !== 0 && after) {
    // A cursor the journal no longer has (rotated away, another boot's): the latest lines instead.
    return journalAfter(name, null, lines);
  }
  return parseJournalPage(r.out);
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

export class SystemdRunner implements AppRunner {
  readonly kind = 'systemd' as const;

  unit(name: string): string {
    return unitName(name);
  }

  async apply(name: string, rec: AppRecord, _vars: readonly [string, string][], restart: boolean): Promise<void> {
    // The variables are the unit's EnvironmentFile, which the app host has written.
    if (writeUnit(name, rec)) {
      await systemctl('daemon-reload');
    }
    if (!rec.enabled) {
      await systemctl('disable', '--now', unitName(name));
    } else if (restart) {
      await systemctl('enable', unitName(name));
      await systemctl('restart', unitName(name));
    } else {
      await systemctl('enable', '--now', unitName(name));
    }
  }

  state(name: string): Promise<RunState> {
    return unitState(name);
  }

  logs(name: string, lines: number): Promise<string[]> {
    return journal(name, lines);
  }

  async logsAfter(name: string, after: string | undefined, lines: number, waitMs: number, signal?: AbortSignal): Promise<LogPage> {
    if (fake()) {
      return { lines: [], next: after ?? NO_CURSOR };
    }
    const known = after !== undefined && JOURNAL_CURSOR_RE.test(after) && after !== NO_CURSOR ? after : null;
    // Without a cursor the caller wants the latest lines at once; NO_CURSOR came from a call that found none yet.
    const wait = after === undefined ? 0 : waitMs;
    const until = Date.now() + wait;
    for (;;) {
      const page = await journalAfter(name, known, lines);
      if (page.lines.length > 0 || Date.now() >= until || signal?.aborted) {
        return { lines: page.lines, next: page.cursor ?? known ?? NO_CURSOR };
      }
      await sleep(Math.min(1000, Math.max(50, until - Date.now())), signal);
    }
  }

  async remove(name: string): Promise<void> {
    await systemctl('disable', '--now', unitName(name));
    removeUnit(name);
    await systemctl('daemon-reload');
  }

  async stopAll(): Promise<void> {
    // Units are systemd's: they keep running while the hub is down, and their apps reconnect to the next one.
  }
}
