// `fr app deploy [dir]` (design uno-q-services, UNOQ-2; apps-a2 D3): an app folder to a hub: the one on this machine,
// or with `fr --at <hub> app deploy` another hub of the network, through the hubs' link. It reads and checks
// fractonica.app.json here, packs the folder (a gzipped tar without node_modules and .git), sends it in app_upload
// chunks (each request under the hub's 1 MiB body limit) and runs app_deploy, whose job installs and starts it.
// --follow then stays and prints the app's log.
// Hand-written because it reads a local folder; app_upload and app_deploy keep their generated commands
// (`fr app upload`, `fr app install`) for scripts and agents.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

import type { Command } from 'commander';

import { APP_BUNDLE_MAX_BYTES, APP_CHUNK_MAX_BYTES, findOp, MAX_WAIT_S, type OpDef } from '@fractonica/protocol';

import { followLog, hubReady, loadManifest } from './app-dev.ts';
import { atHubName, callTimeoutMs, hubCall, hubUrl } from './client.ts';
import type { CliKit } from './kit.ts';

const OP = 'app_deploy';

export function addAppDeployCommand(app: Command, kit: CliKit): void {
  app
    .command('deploy')
    .description(
      "Deploy a folder as an app on this machine's hub, or with `fr --at <hub> app deploy` on another hub of the network (fr hub peers lists them): checks its fractonica.app.json, packs it without node_modules and .git, uploads it, then installs and starts it (app_deploy) and waits until it runs. To work on an app, fr app dev runs it from its folder.",
    )
    .argument('[dir]', 'the app folder, holding fractonica.app.json', '.')
    .option('--follow', "then stay and print the app's log until interrupted")
    .action(async (dirArg: string, opts: { follow?: boolean }) => {
      const say = (line: string) => {
        if (!kit.json()) {
          process.stderr.write(`${line}\n`);
        }
      };
      const loaded = loadManifest(dirArg);
      if ('error' in loaded) {
        return kit.fail('INVALID_SOURCE', loaded.error, OP);
      }
      const { dir, manifest } = loaded;
      const notReady = await hubReady(OP);
      if (notReady) {
        return kit.emit(notReady, OP);
      }
      const at = atHubName();
      const where = at ? `hub ${at} (through ${hubUrl()})` : hubUrl();

      // Plain ustar (no pax headers, no macOS metadata, no ._ files: COPYFILE_DISABLE), which BusyBox's tar on the
      // board reads.
      const macOnly = process.platform === 'darwin' ? ['--no-mac-metadata', '--no-xattrs'] : [];
      const tar = spawnSync('tar', ['--format=ustar', ...macOnly, '-czf', '-', '--exclude', './node_modules', '--exclude', './.git', '-C', dir, '.'], {
        env: { ...process.env, COPYFILE_DISABLE: '1' },
        maxBuffer: APP_BUNDLE_MAX_BYTES + 1,
      });
      if (tar.status !== 0 || !tar.stdout) {
        return kit.fail('INVALID_SOURCE', `tar failed: ${tar.stderr?.toString().trim() || tar.error?.message || 'no output'}`, OP);
      }
      const bundle: Buffer = tar.stdout;
      if (bundle.length > APP_BUNDLE_MAX_BYTES) {
        return kit.fail('INVALID_SOURCE', `the packed folder is ${bundle.length} B; the most is ${APP_BUNDLE_MAX_BYTES} (leave build output and data out)`, OP);
      }
      const sha256 = createHash('sha256').update(bundle).digest('hex');
      const uploadId = randomBytes(8).toString('hex');
      say(`${manifest.name}: ${manifest.kind}, ${(bundle.length / 1024).toFixed(1)} KB packed, uploading to ${where}`);
      for (let offset = 0; offset < bundle.length; offset += APP_CHUNK_MAX_BYTES) {
        const chunk = bundle.subarray(offset, offset + APP_CHUNK_MAX_BYTES);
        const r = await hubCall(
          'app_upload',
          { name: manifest.name, upload_id: uploadId, offset, total_bytes: bundle.length, data_b64: chunk.toString('base64') },
          60_000,
        );
        if (!r.ok) {
          return kit.emit(r, 'app_upload');
        }
      }
      say('installing and starting it on the hub (npm install, start, check)');
      if (!opts.follow) {
        return kit.run(OP, { name: manifest.name, upload_id: uploadId, sha256 });
      }
      const input = { name: manifest.name, upload_id: uploadId, sha256, wait_s: MAX_WAIT_S };
      const r = await hubCall(OP, input, callTimeoutMs(findOp(OP) as OpDef, input));
      const job = r.data as { status?: string; result?: { state?: string; url?: string | null } } | undefined;
      if (!r.ok || job?.status !== 'completed') {
        return kit.emit(r, OP);
      }
      say(`${manifest.name} is ${job.result?.state ?? 'deployed'} on ${where}${job.result?.url ? ` at ${job.result.url}` : ''}; its log follows, Ctrl-C ends this (the app keeps running)`);
      return kit.emit(await followLog(manifest.name, 20, kit.json()), 'app_logs_wait');
    });
}
