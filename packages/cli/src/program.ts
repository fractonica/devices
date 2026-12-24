// `fr`: the Fractonica CLI's full program (main.ts loads it for every command but `fr time`). Op commands are generated
// from the operation registry; `doctor`, `gen`, `time` and `hub start|stop|restart` run locally without a hub (spec 09
// §9.5). `fr mcp`, `fr serial lease|monitor`,
// `fr codegen client`, `fr display window` (design m2-c5-display D6), `fr audio record|play|tone` (design
// audio-a1 D9) and `fr app deploy|dev|logs|new` (design apps-a2) are hand-written in their own modules (design c6 §3.3).

import { resolve as resolvePath } from 'node:path';

import { Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { z } from 'zod';

import { runDoctor, type HubSelfTests } from '@fractonica/host';
import { cliFlag, findOp, LOCAL_TIME_OPS, MAX_WAIT_S, OPS, REGISTRY_HASH, type ErrorCode, type HttpsStatus, type OpDef, type Result } from '@fractonica/protocol';

import { callTimeoutMs, hubCall, hubHealth, setAtHub, takeAtHub } from './client.ts';
import { addAudioCommands, AUDIO_CLI_OPS } from './audio.ts';
import { addCsiCommands, CSI_CLI_OPS } from './csi.ts';
import { addViewCommand, VIEW_CLI_OPS } from './view.ts';
import { addCodegenClientCommand, CODEGEN_CLIENT_OPS } from './codegen-client.ts';
import { addDisplayWindowCommand } from './display.ts';
import { genAll, genFirmware } from './gen.ts';
import { compactHub, restartHub, startHub, stopHub } from './hub.ts';
import type { CliKit } from './kit.ts';
import { addAppDeployCommand } from './app-deploy.ts';
import { addAppDevCommands, APP_CLI_OPS } from './app-dev.ts';
import { addMcpCommand } from './mcp.ts';
import { cliExitCode, renderChecks, renderResult } from './render.ts';
import { pairingQr } from './render-records.ts';
import { addScreenCommand, SCREEN_CLI_OPS } from './screen.ts';
import { addWidgetCommands, WIDGET_CLI_OPS } from './widget.ts';
import { addSerialCommands, SERIAL_OPS } from './serial.ts';
import { resolveSourceDir, sourceDirFor } from './source.ts';
import { addTimeCommands } from './time.ts';
import { trustCert } from './trust.ts';

const program = new Command('fr')
  .description('Fractonica: build, flash, monitor and drive ESP32 device networks')
  .option('--json', 'print one JSON Result envelope on stdout')
  .showHelpAfterError()
  // Usage errors throw instead of exiting 1, and the catch at the bottom turns them into an
  // INVALID_ARGS Result (exit 64). Set before any command(): subcommands copy these when created.
  .exitOverride()
  .configureOutput({ outputError: () => {} });

const isJson = () => Boolean(program.opts().json);

// A reader that stops early (`fr logs | head`) closes the pipe; that ends output, not an error.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (e: NodeJS.ErrnoException) => process.exit(e.code === 'EPIPE' ? (process.exitCode ?? 0) : 1));
}

/** Exits once stdout and stderr have drained: process.exit() drops what a pipe has not taken yet (past 64 KB on macOS). */
async function exit(code: number, out = '', err = ''): Promise<never> {
  process.exitCode = code;
  await new Promise((res) => process.stderr.write(err, res));
  await new Promise((res) => process.stdout.write(out, res));
  process.exit(code);
}

async function emit(r: Result, op: string): Promise<never> {
  if (isJson()) {
    return exit(cliExitCode(op, r), JSON.stringify(r) + '\n');
  }
  const { out, err } = renderResult(op, r);
  // A pairing link is drawn as a QR code too, for a phone to scan: on a terminal only, never into a pipe or a log.
  const qr = op === 'pairing_make' && r.ok && out && process.stdout.isTTY ? pairingQr(r.data, { color: true, columns: process.stdout.columns || undefined }) : '';
  return exit(cliExitCode(op, r), out && out + '\n' + (qr && qr + '\n'), err && err + '\n');
}

function fail(code: ErrorCode, message: string, op: string, remediation?: { cli?: string; human?: string }[]): Promise<never> {
  return emit({ ok: false, cursor: '', error: { code, message, retryable: false, ...(remediation ? { remediation } : {}) } }, op);
}

function unwrap(schema: z.ZodType): { base: z.ZodType; optional: boolean; def: unknown } {
  let s: z.ZodType = schema;
  let optional = false;
  let def: unknown;
  while (s instanceof z.ZodOptional || s instanceof z.ZodDefault) {
    if (s instanceof z.ZodDefault) {
      def = s.def.defaultValue;
    }
    optional = true;
    s = s.unwrap() as z.ZodType;
  }
  return { base: s, optional, def };
}

const attrOf = (flag: string) => flag.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/**
 * Old names a top-level group still answers to (design face-f1 D11: `fr clock` became `fr rtc` with the capability's
 * rename to fr.rtc).
 */
export const GROUP_ALIASES: Readonly<Record<string, readonly string[]>> = { rtc: ['clock'] };

function group(path: string[]): Command {
  let cmd = program;
  for (const [i, name] of path.entries()) {
    let next = cmd.commands.find((c) => c.name() === name);
    if (!next) {
      next = cmd.command(name);
      for (const alias of i === 0 ? (GROUP_ALIASES[name] ?? []) : []) {
        next.alias(alias);
      }
    }
    cmd = next;
  }
  return cmd;
}

const numeric = (v: string) => v.trim() !== '' && Number.isFinite(Number(v));

/** An option's value for a numeric field (`--seconds 5`, `--window 60`): a number, or a usage error. */
function parseNumber(v: string): number {
  if (!numeric(v)) {
    throw new InvalidArgumentError('not a number');
  }
  return Number(v);
}

/**
 * A positional's word as its field takes it: a number for a numeric field (`fr camera sd fetch <device> <recording>`)
 * when the word is one, else the word itself (a field that takes a number or a word, like `bind rm <device> <slot>`
 * with `all`, keeps the word; the hub's schema says what is wrong otherwise).
 */
function coerceWord(field: z.ZodType, word: string): string | number {
  const { base } = unwrap(field);
  return base instanceof z.ZodNumber && numeric(word) ? Number(word) : word;
}

/**
 * The password from a terminal: prompted on stderr, read with echo off (raw mode), up to Enter; Ctrl-C aborts.
 * Piped stdin (`--password-stdin < file`, `printf … |`) is read as before.
 */
async function readSecretTty(prompt: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  try {
    return await new Promise<string>((resolve, reject) => {
      let s = '';
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n' || ch === '\u0004') {
            stdin.off('data', onData);
            return resolve(s);
          }
          if (ch === '\u0003') {
            stdin.off('data', onData);
            return reject(new Error('cancelled'));
          }
          if (ch === '\u007f' || ch === '\b') {
            s = [...s].slice(0, -1).join('');
          } else if (ch >= ' ') {
            s += ch;
          }
        }
      };
      stdin.on('data', onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stderr.write('\n');
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return readSecretTty('Wi-Fi password (not shown): ');
  }
  let s = '';
  for await (const chunk of process.stdin) {
    s += chunk;
  }
  return s.replace(/\r?\n$/, '');
}

/**
 * Generated commands whose fields are paths on the Mac: a relative one is taken from the shell's directory (the hub needs
 * them absolute, and its working directory is not yours), as the hand-written audio and csi commands do.
 */
const MAC_PATH_FIELDS: Record<string, readonly string[]> = { storage_put: ['file'], storage_get: ['out'], sensor_record: ['out'] };

async function invoke(op: OpDef, input: Record<string, unknown>, follow: boolean): Promise<never> {
  const shape = op.input.shape as Record<string, z.ZodType>;
  for (const f of MAC_PATH_FIELDS[op.name] ?? []) {
    if (typeof input[f] === 'string') {
      input[f] = resolvePath(input[f] as string);
    }
  }
  if ('source_dir' in shape && input.source_dir === undefined) {
    const src = resolveSourceDir();
    if (!src) {
      return fail('INVALID_SOURCE', `${process.cwd()} is not inside a Fractonica checkout, and neither is this fr`, op.name, [{ human: 'cd into the repo or pass --source-dir' }]);
    }
    input.source_dir = src;
  }
  if (op.kind === 'job' && input.wait_s === undefined) {
    input.wait_s = MAX_WAIT_S; // the CLI waits by default; REST/MCP default to 0
  }
  const health = await hubHealth();
  if (!health) {
    return fail('HUB_UNREACHABLE', 'the hub is not running', op.name, [{ cli: 'fr hub start' }]);
  }
  if (health.registry_hash !== REGISTRY_HASH && op.name !== 'hub_status') {
    return fail('HUB_VERSION_MISMATCH', `hub registry ${health.registry_hash} != CLI ${REGISTRY_HASH}`, op.name, [{ cli: 'fr hub restart' }]);
  }
  const r = await hubCall(op.name, input, callTimeoutMs(op, input));
  if (!follow || !r.ok) {
    return emit(r, op.name);
  }
  // `fr logs --follow`: print, then poll forward from the last cursor until interrupted.
  let since = (r.data as { next_cursor: string }).next_cursor;
  const print = (res: Result) => {
    const lines = (res.data as { lines: { cursor: string; device: string; text: string }[] }).lines;
    for (const l of lines) {
      process.stdout.write(isJson() ? JSON.stringify(l) + '\n' : `${l.cursor} ${l.device} ${l.text}\n`);
    }
    since = (res.data as { next_cursor: string }).next_cursor;
  };
  print(r);
  for (;;) {
    await new Promise((res) => setTimeout(res, 300));
    const next = await hubCall(op.name, { ...input, since, direction: 'forward' }, 10_000);
    if (!next.ok) {
      return emit(next, op.name);
    }
    print(next);
  }
}

function addOp(op: OpDef): void {
  const cmd = group(op.cli.path).description(op.summary);
  const shape = op.input.shape as Record<string, z.ZodType>;
  const positional = op.cli.positional ?? [];
  const isOptional = (p: string) => unwrap(shape[p]).optional;
  // Commander fills positionals left to right, so an optional one before a required one
  // (`wait log [selector] <pattern>`) would take a lone word. Such commands declare every
  // positional optional to commander and place the words in the action instead.
  const optionalFirst = positional.some((p, i) => isOptional(p) && positional.slice(i + 1).some((q) => !isOptional(q)));
  positional.forEach((p, i) => {
    const name = op.cli.variadic && i === positional.length - 1 ? `${p}...` : p;
    cmd.argument(optionalFirst || isOptional(p) ? `[${name}]` : `<${name}>`, shape[p].description ?? '');
  });
  if (optionalFirst) {
    cmd.usage(`[options] ${positional.map((p) => (isOptional(p) ? `[${p}]` : `<${p}>`)).join(' ')}`);
  }
  for (const [key, field] of Object.entries(shape)) {
    if (positional.includes(key)) {
      continue;
    }
    if (key === 'password') {
      // Write-only secret: never accepted on argv, where ps and shell history would keep it.
      cmd.addOption(new Option('--password-stdin', 'read the Wi-Fi password from stdin'));
      continue;
    }
    const { base, optional, def } = unwrap(field);
    const flag = cliFlag(key);
    let desc = field.description ?? base.description ?? '';
    if (def !== undefined) {
      desc += `${desc ? ' ' : ''}(default ${JSON.stringify(def)})`;
    }
    if (key === 'wait_s' && op.kind === 'job') {
      desc = `seconds to wait for the job (CLI default ${MAX_WAIT_S}, max ${MAX_WAIT_S})`;
    }
    const commas = op.cli.commas?.includes(key) ?? false;
    if (base instanceof z.ZodArray) {
      desc += `${desc ? ' ' : ''}(${commas ? 'separate several with commas, or repeat' : 'repeat for more'})`;
    }
    const o =
      base instanceof z.ZodBoolean
        ? new Option(`--${flag}`, desc)
        : new Option(`--${flag} <${base instanceof z.ZodNumber ? 'n' : 'value'}>`, desc);
    if (base instanceof z.ZodNumber) {
      o.argParser(parseNumber);
    }
    if (base instanceof z.ZodArray) {
      // A list field (logs_assert --expect A --expect B): each use adds one item, in order, and with `commas` as many as it has.
      o.argParser((v: string, prev: string[] | undefined) => [...(prev ?? []), ...(commas ? v.split(',').map((x) => x.trim()) : [v])]);
    }
    if (base instanceof z.ZodEnum) {
      o.choices(base.options as string[]);
    }
    if (!optional && key !== 'source_dir') {
      o.makeOptionMandatory(true);
    }
    cmd.addOption(o);
  }
  if (op.name === 'logs_read') {
    cmd.option('--follow', 'keep printing new lines until interrupted');
  }
  if (op.name === 'client_cert') {
    cmd.option('--trust', "have this Mac trust it, so its browsers open the hub's https pages without a warning (on the hub's own Mac; macOS asks for your password)");
  }
  cmd.action(async (...args: unknown[]) => {
    const opts = cmd.opts() as Record<string, unknown>;
    const input: Record<string, unknown> = {};
    // A variadic positional arrives as an array; its words are joined back into one value.
    const words = positional
      .map((_, i) => (Array.isArray(args[i]) && args[i].length ? args[i].join(' ') : args[i]))
      .filter((a): a is string => typeof a === 'string');
    let slots = positional;
    for (const p of positional) {
      if (slots.length > words.length && isOptional(p)) {
        slots = slots.filter((q) => q !== p);
      }
    }
    slots.forEach((p, i) => {
      if (words[i] !== undefined) {
        input[p] = coerceWord(shape[p], words[i]);
      }
    });
    const missing = positional.find((p) => !isOptional(p) && input[p] === undefined);
    if (missing) {
      return fail('INVALID_ARGS', `missing required argument '${missing}'`, op.name);
    }
    for (const key of Object.keys(shape)) {
      const v = opts[attrOf(cliFlag(key))];
      if (!positional.includes(key) && key !== 'password' && v !== undefined) {
        input[key] = v;
      }
    }
    if (opts.passwordStdin) {
      input.password = await readStdin();
    }
    if (op.name === 'client_cert' && opts.trust) {
      const r = await hubCall(op.name, input, 10_000);
      return emit(r.ok ? await trustCert(r.data as HttpsStatus) : r, op.name);
    }
    await invoke(op, input, Boolean(opts.follow));
  });
}

program
  .command('doctor')
  .description('Check the host toolchain (works without a hub); --fix installs the fr shim and the pytools sidecar')
  .option('--fix', 'apply safe fixes')
  .action(async (opts: { fix?: boolean }) => {
    // The running hub's own LNP self-test and advert (08 §8.11): read from hub_status, never probed here,
    // since macOS attributes Local Network access to the app that launched the probing process.
    const hubSelfTests = async () => {
      const r = await hubCall('hub_status', {}, 3000);
      return r.ok ? ((r.data ?? null) as HubSelfTests | null) : null;
    };
    // Outside a checkout (the shim runs from anywhere), the checks are about the checkout this CLI runs from.
    const src = sourceDirFor();
    const checks = await runDoctor({ sourceDir: src?.dir ?? null, sourceFrom: src?.from ?? 'cwd', fix: Boolean(opts.fix), hub: hubSelfTests });
    const ok = !checks.some((c) => c.level === 'error');
    await exit(ok ? 0 : 1, (isJson() ? JSON.stringify({ ok, data: { checks }, cursor: '' }) : renderChecks(checks)) + '\n');
  });

const gen = program
  .command('gen')
  .description('Regenerate the committed codec, catalog and golden-vector outputs from schema/ (works without a hub)')
  .option('--check', 'only compare; list stale files and exit 1 if any')
  .action(async (opts: { check?: boolean }) => emit(await genAll({ check: Boolean(opts.check), cwd: process.cwd() }), 'gen'));
gen
  .command('firmware')
  .description("Generate a profile's firmware composition (fr_board, components.cmake, sdkconfig.board, fr_manifest.json; sdkconfig.fault with --fault)")
  .requiredOption('--profile <name>', 'profile name, e.g. c6-pad')
  .option('--out <dir>', 'output directory (default: firmware/apps/<app>/build/<profile>-debug/fr_gen, as fr build uses)')
  .addOption(new Option('--fault <kind>', 'a fault build: also write the sdkconfig.fault layer (default out dir <profile>-debug-fault)').choices(['health']))
  .action(async (opts: { profile: string; out?: string; fault?: 'health' }) =>
    emit(await genFirmware({ profile: opts.profile, out: opts.out, fault: opts.fault, cwd: process.cwd() }), 'gen_firmware'),
  );

const hub = group(['hub']).description('Run and inspect the hub daemon');
hub
  .command('start')
  .description('Start the hub as a detached daemon (or --foreground)')
  .option('--foreground', 'run in this terminal')
  .action(async (opts: { foreground?: boolean }) => {
    const r = await startHub(Boolean(opts.foreground));
    const ok = r.started || Boolean(r.already);
    await emit(ok ? { ok, data: r, cursor: '' } : { ok, cursor: '', error: { code: 'HUB_UNREACHABLE', message: r.error ?? `hub did not start; see ${r.log}`, retryable: true } }, 'hub_start');
  });
// Both refuse with LOCKED (exit 5) while jobs are queued or working, unless --force.
hub
  .command('stop')
  .description('Stop the hub daemon (refuses while jobs are queued or working)')
  .option('--force', 'stop even if that aborts queued or working jobs')
  .action(async (opts: { force?: boolean }) => emit(await stopHub(Boolean(opts.force)), 'hub_stop'));
hub
  .command('restart')
  .description('Restart the hub daemon (picks up new code; refuses while jobs are queued or working)')
  .option('--force', 'restart even if that aborts queued or working jobs')
  .action(async (opts: { force?: boolean }) => emit(await restartHub(Boolean(opts.force)), 'hub_restart'));
hub
  .command('compact')
  .description('Rewrite hub.db to give the space pruning freed back to the disk (VACUUM; only while the hub is stopped)')
  .action(async () => emit(await compactHub(), 'hub_compact'));

// Ops whose commands are hand-written (design c6 §3.3) get none generated. The time ops are computed locally (time.ts).
const handWritten = new Set<string>([...SERIAL_OPS, ...CODEGEN_CLIENT_OPS, ...AUDIO_CLI_OPS, ...CSI_CLI_OPS, ...APP_CLI_OPS, ...VIEW_CLI_OPS, ...SCREEN_CLI_OPS, ...WIDGET_CLI_OPS, ...LOCAL_TIME_OPS]);
addTimeCommands(program, { json: isJson, exit });
for (const op of OPS) {
  if (!handWritten.has(op.name)) {
    addOp(op as unknown as OpDef);
  }
}

// `fr ports` alone lists them (`fr ports ls`).
group(['ports'])
  .description('USB serial ports: list them, lend one to another program, ignore one, or let the hub claim one')
  .action(() => invoke(findOp('port_list')!, {}, false));

const kit: CliKit = {
  json: isJson,
  run: (name, input) => invoke(findOp(name)!, input, false),
  emit,
  fail,
  exit,
};
addSerialCommands(group(['serial']), kit);
addCodegenClientCommand(group(['codegen']), kit);
addDisplayWindowCommand(group(['display']), kit);
addAudioCommands(group(['audio']), kit);
addCsiCommands(group(['csi']), kit);
addViewCommand(program, kit);
addScreenCommand(program, kit);
addWidgetCommands(program, group(['widget']), kit);
addAppDeployCommand(group(['app']), kit);
addAppDevCommands(group(['app']), kit);
addMcpCommand(program, kit);

program.addHelpText(
  'after',
  '\nSeveral hubs in one network: an op for a board runs at the hub that holds it. `fr --at <hub> <command>` (before the\ncommand) runs any hub command on the hub named (fr hub peers lists them), e.g. `fr --at uriel ports ls`.',
);

/** Commands that act on this machine and its own hub process: `--at` names a hub for an op, so it is refused with them. */
const LOCAL_COMMANDS: readonly string[][] = [['doctor'], ['gen'], ['time'], ['mcp'], ['hub', 'start'], ['hub', 'stop'], ['hub', 'restart'], ['hub', 'compact'], ['serial'], ['display', 'window']];

// `--at <hub>` is taken out of the words before the command (some commands have an --at of their own).
const taken = takeAtHub(process.argv.slice(2));
const argv = [...process.argv.slice(0, 2), ...taken.rest];

try {
  if (taken.at !== undefined) {
    const words = taken.rest.filter((w) => !w.startsWith('-'));
    const localCmd = LOCAL_COMMANDS.find((c) => c.every((w, i) => words[i] === w));
    if (taken.rest.includes('--json')) {
      program.setOptionValue('json', true);
    }
    if (!/^[a-z0-9]([a-z0-9-]{0,29}[a-z0-9])?$/.test(taken.at)) {
      await fail('INVALID_ARGS', `--at takes a hub's name (a lowercase label, e.g. --at uriel; fr hub peers lists them), not ${JSON.stringify(taken.at)}`, 'cli');
    }
    if (localCmd) {
      await fail('INVALID_ARGS', `fr ${localCmd.join(' ')} acts on this machine, not through a hub's ops: --at ${taken.at} does not apply (on that machine: fr ${localCmd.join(' ')})`, 'cli');
    }
    setAtHub(taken.at);
  }
  await program.parseAsync(argv);
} catch (e) {
  if (!(e instanceof CommanderError)) {
    await fail('INTERNAL', e instanceof Error ? e.message : String(e), 'cli');
  } else if (e.exitCode === 0 && ['commander.helpDisplayed', 'commander.help', 'commander.version'].includes(e.code)) {
    await exit(0);
  } else {
    // A group run without a subcommand prints its help and lands here too (code commander.help, exit 1).
    await fail('INVALID_ARGS', e.code === 'commander.help' ? 'missing subcommand' : e.message.replace(/^error: /, ''), 'cli');
  }
}
