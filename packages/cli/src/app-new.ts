// `fr app new <name>` (design apps-a2 D6): a small working hub app in a new folder: the manifest, a program on
// startApp() (@fractonica/sdk/app), one pure module with its test, and a README with the three commands. A worker by
// default; --web adds a page and a JSON API on PORT. Nothing here asks a hub.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import type { Command } from 'commander';

import { APP_NAME_RE } from '@fractonica/protocol';

import type { CliKit } from './kit.ts';

const OP = 'app_new';

export interface NewAppFile {
  path: string;
  text: string;
}

const SUMMARY_LIB = `// What the app says about the hub's devices. Pure (no hub, no clock), so it is tested as it is.

/** "2 of 3 online: pad-c6, tap-a" for a list of { alias, online }. */
export function summary(devices) {
  const on = devices.filter((d) => d.online).map((d) => d.alias).sort();
  if (devices.length === 0) {
    return 'no devices on the hub yet';
  }
  return \`\${on.length} of \${devices.length} online\${on.length ? \`: \${on.join(', ')}\` : ''}\`;
}
`;

const SUMMARY_TEST = `// node --test test/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { summary } from '../lib/summary.mjs';

test('says who is online, by name', () => {
  assert.equal(summary([]), 'no devices on the hub yet');
  assert.equal(summary([{ alias: 'b', online: true }, { alias: 'a', online: true }, { alias: 'c', online: false }]), '2 of 3 online: a, b');
  assert.equal(summary([{ alias: 'c', online: false }]), '0 of 1 online');
});
`;

const worker = (name: string) => `// ${name}: a Fractonica hub app (a worker). Work on it with \`fr app dev\`, put it on a hub with \`fr app deploy\`.
// The hub gives it its variables; startApp() reads them, connects, and stops it cleanly on SIGTERM.
import { startApp } from '@fractonica/sdk/app';

import { summary } from './lib/summary.mjs';

const app = await startApp();
const devices = () => app.hub.devices.all().map((d) => ({ alias: d.alias, online: d.online }));

const say = () => console.log(\`${name}: \${summary(devices())}\`);
say();
app.hub.on('device.online', say);
app.hub.on('device.offline', say);

// A device by its alias, a command and an event:
//   const pad = app.hub.devices.byAlias('pad-c6');
//   await pad.raw.call('status', 'blink', { count: 2 });
//   pad.raw.on('boot.down', (e) => console.log('pressed at', e.tHubUs));
// What it keeps goes under app.dataDir, the only folder it may write on a board.
`;

const web = (name: string) => `// ${name}: a Fractonica hub app (a website). Work on it with \`fr app dev\`, put it on a hub with \`fr app deploy\`.
// The hub gives it its variables; startApp() reads them, connects, and stops it cleanly on SIGTERM.
//   GET /             a page with the hub's devices
//   GET /api/devices  the same as JSON
import { createServer } from 'node:http';

import { startApp } from '@fractonica/sdk/app';

import { summary } from './lib/summary.mjs';

const app = await startApp();
const devices = () => app.hub.devices.all().map((d) => ({ id: d.id, alias: d.alias, online: d.online, profile: d.profile }));

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const page = () => \`<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>body{margin:0;padding:24px;background:#0b0f17;color:#e5e7eb;font:15px system-ui,sans-serif}li{margin:6px 0}.off{color:#8b95a5}</style>
<h1>${name}</h1><p>\${esc(summary(devices()))}</p>
<ul>\${devices().map((d) => \`<li class=\${d.online ? 'on' : 'off'}>\${esc(d.alias)} <small>\${esc(d.profile ?? '')}</small></li>\`).join('')}</ul>
</html>\`;

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (path === '/api/devices') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(\`\${JSON.stringify({ devices: devices() }, null, 1)}\\n\`);
  } else if (path === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }).end(page());
  } else {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found\\n');
  }
});
server.listen(app.port, () => console.log(\`${name} \${app.version ?? ''} on port \${app.port}\`));
app.onStop(() => server.close());
`;

const readme = (name: string, isWeb: boolean) => `# ${name}

A Fractonica hub app (${isWeb ? 'a website' : 'a worker'}): the hub runs it next to itself and gives it the hub's devices
through \`@fractonica/sdk\`.

\`\`\`bash
fr app dev                      # run it here, against this machine's hub; a saved file starts it again
fr app deploy                   # run it on this machine's hub as a service
fr --at <hub> app deploy        # the same on another hub of the network (fr hub peers lists them)
fr app logs ${name} --follow
node --test test/*.test.mjs
\`\`\`

| File | What |
|---|---|
| \`fractonica.app.json\` | The manifest: name, kind, the start command |
| \`${isWeb ? 'server' : 'main'}.mjs\` | The app: \`startApp()\`, then its own work |
| \`lib/summary.mjs\` | A pure part, with its test in \`test/\` |

The hub sets \`FR_HUB_URL\`, \`FR_APP_TOKEN\`, \`DATA_DIR\`${isWeb ? ', `PORT`' : ''} and \`FR_APP\`; \`startApp()\` reads them. What the app keeps goes
under \`DATA_DIR\` (\`app.dataDir\`). A setting of its own is \`fr app env ${name} --set NAME=value\`, and \`NAME=value fr app dev\`
while working on it.
`;

/** The files of a new app, by path in its folder. */
export function newAppFiles(name: string, isWeb: boolean): NewAppFile[] {
  const start = isWeb ? 'server.mjs' : 'main.mjs';
  const manifest = { name, kind: isWeb ? 'web' : 'worker', start: `node ${start}`, description: '', version: '0.1.0' };
  return [
    { path: 'fractonica.app.json', text: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: start, text: isWeb ? web(name) : worker(name) },
    { path: join('lib', 'summary.mjs'), text: SUMMARY_LIB },
    { path: join('test', 'summary.test.mjs'), text: SUMMARY_TEST },
    { path: 'README.md', text: readme(name, isWeb) },
  ];
}

export function addAppNewCommand(app: Command, kit: CliKit): void {
  app
    .command('new')
    .description('Write a small working app into a new folder: the manifest, a program on startApp() (@fractonica/sdk/app), a tested module and a README. A worker, or a website with --web. Then: fr app dev.')
    .argument('<name>', "the app's name: a-z, 0-9 and -, 2-32 characters, starting with a letter")
    .option('--web', 'a website: it serves a page and a JSON API on PORT')
    .option('--dir <path>', 'the folder to write (default ./<name>)')
    .action(async (name: string, opts: { web?: boolean; dir?: string }) => {
      if (!APP_NAME_RE.test(name)) {
        return kit.fail('INVALID_ARGS', `${JSON.stringify(name)} is not an app name: a-z, 0-9 and -, 2-32 characters, starting with a letter`, OP);
      }
      const dir = resolve(opts.dir ?? name);
      if (existsSync(dir) && readdirSync(dir).length > 0) {
        return kit.fail('INVALID_ARGS', `${dir} exists and is not empty: name another folder with --dir`, OP);
      }
      const files = newAppFiles(name, Boolean(opts.web));
      for (const f of files) {
        mkdirSync(join(dir, f.path, '..'), { recursive: true });
        writeFileSync(join(dir, f.path), f.text);
      }
      const shown = relative(process.cwd(), dir) || '.';
      if (kit.json()) {
        return kit.exit(0, `${JSON.stringify({ ok: true, data: { name, kind: opts.web ? 'web' : 'worker', dir, files: files.map((f) => f.path) }, cursor: '' })}\n`);
      }
      return kit.exit(0, `${name}: ${files.length} files in ${shown}\n${files.map((f) => `  ${f.path}`).join('\n')}\nnext: cd ${shown} && fr app dev\n`);
    });
}
