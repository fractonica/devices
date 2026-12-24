// The hub's own certificate, for the client port's `https` (design web-device-w1 §2): a browser gives a page its camera
// and microphone only over https, and a hub at home has a name nobody else can vouch for. So the hub vouches for itself:
// a root that signs exactly one certificate, for this hub's name and address, and whose key is then gone: it is never
// written anywhere. The root also names what it is good for (name constraints), so a device that installs it trusts this
// one hub with it and nothing else, whoever gets hold of the files.
//
// The price: it cannot be renewed. When its time is over, or the hub has another name, there is a new one and every
// device that installed the old one installs the new. Hence one file a name (FR_HOME/https/<name>.pem): a computer that
// is `desk.local` again tomorrow has its old certificate again.
//
// Node reads certificates (crypto.X509Certificate) and does not make them, so the few lines of DER are here.

import { createHash, createPrivateKey, generateKeyPairSync, type KeyObject, randomBytes, sign, X509Certificate } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { join } from 'node:path';

/** Apple takes at most 825 days from a certificate somebody installed. */
const DAYS = 820;
const DAY_MS = 86_400_000;
/** Before this the clock of a small computer that just started is not set: a certificate made then would be wrong for good. */
const CLOCK_IS_SET = Date.UTC(2026, 0, 1);

export interface HubCert {
  /** For https.createServer: the hub's key, and the certificate with its root behind it. */
  key: string;
  cert: string;
  /** What a device installs, as the bytes of a .crt file. */
  root: Buffer;
  /** The names and addresses it is good for. */
  names: string[];
  /** When it ends, Unix ms. */
  until: number;
  /** SHA-256 of the root, as a device shows it: AB:CD:… */
  fingerprint: string;
}

// ---- DER -------------------------------------------------------------------------------------------------------------

const tlv = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...len]), body]);
};
const seq = (...parts: Uint8Array[]): Buffer => tlv(0x30, ...parts);
const octets = (b: Uint8Array): Buffer => tlv(0x04, b);
const bits = (b: Uint8Array, unused = 0): Buffer => tlv(0x03, Buffer.from([unused]), b);
const TRUE = Buffer.from([0x01, 0x01, 0xff]);

function oid(text: string): Buffer {
  const [a, b, ...rest] = text.split('.').map(Number) as [number, number, ...number[]];
  const out = [a * 40 + b];
  for (const v of rest) {
    const seven = [v & 0x7f];
    for (let x = v >> 7; x > 0; x >>= 7) {
      seven.unshift((x & 0x7f) | 0x80);
    }
    out.push(...seven);
  }
  return tlv(0x06, Buffer.from(out));
}

/** UTCTime until 2049, as the standard wants it. */
const time = (ms: number): Buffer => tlv(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`, 'latin1'));

/** `O=Fractonica, CN=<name>`: what a device's list of certificates shows. */
const nameOf = (cn: string): Buffer => seq(tlv(0x31, seq(oid('2.5.4.10'), tlv(0x0c, Buffer.from('Fractonica')))), tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn, 'utf8').subarray(0, 64)))));

const ext = (id: string, critical: boolean, value: Uint8Array): Buffer => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));
const ipv4 = (a: string): Buffer => Buffer.from(a.split('.').map(Number));

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

function certificate(o: { subject: Buffer; issuer: Buffer; spki: Buffer; signer: KeyObject; from: number; until: number; extensions: Buffer[] }): Buffer {
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40; // positive, and never a leading zero
  const tbs = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serial), ECDSA_SHA256, o.issuer, seq(time(o.from), time(o.until)), o.subject, o.spki, tlv(0xa3, seq(...o.extensions)));
  return seq(tbs, ECDSA_SHA256, bits(sign('sha256', tbs, o.signer)));
}

const pem = (der: Uint8Array): string => `-----BEGIN CERTIFICATE-----\n${Buffer.from(der).toString('base64').replace(/.{64}(?=.)/g, '$&\n')}\n-----END CERTIFICATE-----\n`;
const spkiOf = (key: KeyObject): Buffer => key.export({ type: 'spki', format: 'der' });
const keyId = (spki: Buffer): Buffer => createHash('sha256').update(spki).digest().subarray(0, 20);

/** A new root with its one certificate. `label` is what a person sees it called: the hub's name. */
export function makeCert(names: readonly string[], label: string, now: number = Date.now()): string {
  const dns = names.filter((n) => !isIPv4(n));
  const ips = names.filter((n) => isIPv4(n));
  const from = now - DAY_MS; // a device whose clock is a little behind takes it too
  const until = from + DAYS * DAY_MS;
  const root = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const leaf = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const [rootSpki, leafSpki] = [spkiOf(root.publicKey), spkiOf(leaf.publicKey)];
  const issuer = nameOf(`Fractonica hub ${label}`);
  // Both kinds are always limited: a kind that is not mentioned would be free. `invalid` and 0.0.0.0 are nobody.
  const permitted = [
    ...(dns.length ? dns : ['invalid']).map((n) => seq(tlv(0x82, Buffer.from(n, 'latin1')))),
    ...(ips.length ? ips : ['0.0.0.0']).map((a) => seq(tlv(0x87, ipv4(a), Buffer.from([255, 255, 255, 255])))),
  ];
  const rootCert = certificate({
    subject: issuer,
    issuer,
    spki: rootSpki,
    signer: root.privateKey,
    from,
    until,
    extensions: [
      ext('2.5.29.19', true, seq(TRUE, tlv(0x02, Buffer.from([0])))), // a CA, with nobody under its one certificate
      ext('2.5.29.15', true, bits(Buffer.from([0x06]), 1)), // keyCertSign, cRLSign
      ext('2.5.29.14', false, octets(keyId(rootSpki))),
      ext('2.5.29.30', true, seq(tlv(0xa0, ...permitted))),
    ],
  });
  const leafCert = certificate({
    // Words where there is no name: an address here would be read as a name, and refused as one the root may not vouch for.
    subject: nameOf(dns[0] ?? `Hub ${label}`),
    issuer,
    spki: leafSpki,
    signer: root.privateKey,
    from,
    until,
    extensions: [
      ext('2.5.29.19', true, seq()),
      ext('2.5.29.15', true, bits(Buffer.from([0x80]), 7)), // digitalSignature
      ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))), // serverAuth
      ext('2.5.29.17', false, seq(...dns.map((n) => tlv(0x82, Buffer.from(n, 'latin1'))), ...ips.map((a) => tlv(0x87, ipv4(a))))),
      ext('2.5.29.14', false, octets(keyId(leafSpki))),
      ext('2.5.29.35', false, seq(tlv(0x80, keyId(rootSpki)))),
    ],
  });
  // The root's key goes out of reach with this function: nothing keeps it.
  return (leaf.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string) + pem(leafCert) + pem(rootCert);
}

/** What a file holds, checked to belong together; throws when it does not. */
export function readCert(text: string): HubCert {
  const key = /-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----\n?/.exec(text)?.[0];
  const [leaf, root] = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----\n?/g) ?? [];
  if (!key || !leaf || !root) {
    throw new Error('not a key with a certificate and its root');
  }
  const [l, r] = [new X509Certificate(leaf), new X509Certificate(root)];
  if (!l.checkPrivateKey(createPrivateKey(key)) || !l.verify(r.publicKey)) {
    throw new Error('its key, certificate and root do not belong together');
  }
  const names = (l.subjectAltName ?? '').split(', ').flatMap((s) => /^(?:DNS|IP Address):(.+)$/.exec(s)?.[1] ?? []);
  return { key, cert: leaf + root, root: r.raw, names, until: Date.parse(l.validTo), fingerprint: r.fingerprint256 };
}

/** A name as a file is called: nothing that climbs. */
const fileOf = (host: string): string => `${host.toLowerCase().replace(/[^a-z0-9.-]/g, '-').replace(/^\.+/, '') || 'hub'}.pem`;

/**
 * The certificate for this hub's name: the one it has, else (none yet, unreadable, over, or `renew`) a new one. Throws
 * while the computer's clock is not set.
 */
export function hubCert(dir: string, o: { host: string; addr: string | null; label: string; renew?: boolean; now?: number }): HubCert {
  const now = o.now ?? Date.now();
  const file = join(dir, fileOf(o.host));
  if (!o.renew) {
    try {
      const have = readCert(readFileSync(file, 'utf8'));
      if (have.until > now && have.names.includes(o.host)) {
        return have;
      }
    } catch {
      // none, or not one: made now
    }
  }
  if (now < CLOCK_IS_SET) {
    throw new Error("this computer's clock is not set yet, so its certificate would carry the wrong dates");
  }
  const text = makeCert([o.host, ...(o.addr && o.addr !== o.host ? [o.addr] : [])], o.label, now);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const next = `${file}.${process.pid}.new`;
  writeFileSync(next, text, { mode: 0o600 });
  renameSync(next, file);
  return readCert(text);
}
