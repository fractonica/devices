// `fr records cert --trust` (design https-h1 D2) against an https port with a hub's certificate. macOS's `security` is
// never run here: a test installs no certificate anywhere.

import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { X509Certificate } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { makeCert, readCert } from '../../hub/src/records/cert.ts';
import { type Security, trustCert } from '../src/trust.ts';

const cert = readCert(makeCert(['desk.local', '192.0.2.7'], 'Desk'));
let server: Server;
let https: { port: number; url: string; names: string[]; fingerprint: string };

beforeAll(async () => {
  server = createServer({ key: cert.key, cert: cert.cert }, (_req, res) => res.end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  https = { port: (server.address() as AddressInfo).port, url: 'https://desk.local:7425', names: cert.names, fingerprint: cert.fingerprint };
});
afterAll(() => server.close());

/** macOS, as far as it matters: trusts what was added; `no`: the person cancels. */
function mac(o: { trusts?: boolean; no?: string } = {}) {
  const did: string[][] = [];
  const files: string[] = [];
  let trusts = o.trusts ?? false;
  const run: Security = (args) => {
    did.push(args);
    const file = args[0] === 'verify-cert' ? args[2]! : args.at(-1)!;
    files.push(file);
    if (args[0] === 'verify-cert') {
      expect(new X509Certificate(readFileSync(file)).ca).toBe(false);
      return { status: trusts ? 0 : 1, said: '' };
    }
    expect(new X509Certificate(readFileSync(file)).fingerprint256).toBe(cert.fingerprint);
    if (o.no) {
      return { status: 1, said: o.no };
    }
    trusts = true;
    return { status: 0, said: '' };
  };
  return { did, files, run };
}

describe('fr records cert --trust', () => {
  it('adds the hub’s root for this user and for web pages, and looks whether that did it', async () => {
    const m = mac();
    expect(await trustCert(https, { platform: 'darwin', run: m.run })).toMatchObject({ ok: true, data: { fingerprint: cert.fingerprint, trusted: 'now' } });
    expect(m.did.map((a) => a[0])).toEqual(['verify-cert', 'add-trusted-cert', 'verify-cert']);
    expect(m.did[1]!.slice(0, -1).join(' ')).toMatch(/^add-trusted-cert -r trustRoot -p ssl -p basic -k .*\/Library\/Keychains\/login\.keychain-db$/);
    expect(m.did[1]).not.toContain('-d'); // that would be the whole Mac
    expect(m.files.some((f) => existsSync(f))).toBe(false);
  });

  it('asks for no password where it is trusted already', async () => {
    const m = mac({ trusts: true });
    expect(await trustCert(https, { platform: 'darwin', run: m.run })).toMatchObject({ ok: true, data: { trusted: 'before' } });
    expect(m.did).toHaveLength(1);
  });

  it('installs nothing that is not what the hub says it has, and says what went wrong', async () => {
    const m = mac();
    const other = { ...https, fingerprint: readCert(makeCert(['desk.local'], 'Desk')).fingerprint };
    expect(await trustCert(other, { platform: 'darwin', run: m.run })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/another certificate/) } });
    expect(await trustCert({ port: null, url: null, error: 'the clock is not set' }, { platform: 'darwin', run: m.run })).toMatchObject({ ok: false, error: { code: 'ENV_MISSING', message: expect.stringMatching(/clock/) } });
    expect(await trustCert(https, { platform: 'linux', run: m.run })).toMatchObject({ ok: false, error: { code: 'ENV_MISSING', remediation: [{ human: expect.stringMatching(/device/) }] } });
    expect(m.did).toEqual([]);
    const cancelled = mac({ no: 'SecTrustSettingsSetTrustSettings: The authorization was canceled by the user.' });
    expect(await trustCert(https, { platform: 'darwin', run: cancelled.run })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/canceled by the user/) } });
  });
});
