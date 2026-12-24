// `fr records cert --trust` (design https-h1 D2): this Mac trusts the certificate the hub on it made, so its browsers open
// the hub's https pages without a warning. It is the person's own act: macOS asks for their password in a window of its
// own, and no op and no agent's tool does it. The certificate is taken from the hub's https port and compared with what
// the hub says of it over loopback; nothing of it crosses the network.

import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:tls';

import type { ErrorCode, HttpsStatus, Result } from '@fractonica/protocol';

/** One run of macOS's `security`: its exit code, and what it said. */
export type Security = (args: string[]) => { status: number | null; said: string };
const security: Security = (args) => {
  const r = spawnSync('/usr/bin/security', args, { encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'] });
  return { status: r.status, said: (r.error?.message ?? `${r.stdout}${r.stderr}`).trim() };
};

/** What the https port shows of itself: its own certificate, and the root behind it. */
function shown(host: string, port: number): Promise<{ leaf: Buffer; root: Buffer }> {
  return new Promise((done, no) => {
    // Not checked here: it is compared with the fingerprint, by the caller.
    const s = connect({ host, port, rejectUnauthorized: false, timeout: 3000 }, () => {
      const c = s.getPeerCertificate(true);
      s.destroy();
      c.raw && c.issuerCertificate?.raw ? done({ leaf: c.raw, root: c.issuerCertificate.raw }) : no(new Error('it shows no certificate'));
    });
    s.on('timeout', () => s.destroy(new Error('no answer')));
    s.on('error', no);
  });
}

export async function trustCert(https: HttpsStatus, o: { platform?: string; run?: Security; host?: string } = {}): Promise<Result> {
  const run = o.run ?? security;
  const no = (code: ErrorCode, message: string, human?: string): Result => ({ ok: false, cursor: '', error: { code, message, retryable: false, ...(human ? { remediation: [{ human }] } : {}) } });
  if ((o.platform ?? process.platform) !== 'darwin') {
    return no('ENV_MISSING', '--trust knows macOS only', 'open the hub’s device page (http://<hub>:7424/device) here › Camera and microphone: it shows the steps for this system');
  }
  if (https.port === null || !https.fingerprint || !https.names?.length) {
    return no('ENV_MISSING', `this hub has no https now${https.error ? `: ${https.error}` : ''}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'fr-cert-'));
  try {
    const { leaf, root } = await shown(o.host ?? '127.0.0.1', https.port);
    if (new X509Certificate(root).fingerprint256 !== https.fingerprint) {
      return no('INTERNAL', `port ${https.port} shows another certificate than the hub says it has: nothing was installed`);
    }
    const [leafFile, rootFile] = [join(dir, 'leaf.pem'), join(dir, 'root.pem')];
    writeFileSync(leafFile, new X509Certificate(leaf).toString());
    writeFileSync(rootFile, new X509Certificate(root).toString());
    const trusts = () => run(['verify-cert', '-c', leafFile, '-p', 'ssl', '-s', https.names![0]!]).status === 0;
    if (trusts()) {
      return { ok: true, cursor: '', data: { ...https, trusted: 'before' } };
    }
    // For this user, not for the whole Mac; for web pages, not for mail or programs.
    const r = run(['add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-p', 'basic', '-k', join(homedir(), 'Library/Keychains/login.keychain-db'), rootFile]);
    if (r.status !== 0) {
      return no('ENV_MISSING', `macOS did not take it: ${r.said || `security ended with ${String(r.status)}`}`, 'run it in a terminal on this Mac’s own screen, where macOS can ask for the password');
    }
    return trusts() ? { ok: true, cursor: '', data: { ...https, trusted: 'now' } } : no('INTERNAL', 'macOS took the certificate and does not trust the hub by it all the same');
  } catch (e) {
    return no('HUB_UNREACHABLE', `the hub’s https port ${https.port} does not answer: ${(e as Error).message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
