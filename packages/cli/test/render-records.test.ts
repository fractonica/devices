// Human rendering of `fr records …` (design unify-u1 D4): a record as one line and in full, lists, the change feed,
// search results, the store's status, clients, a pairing code, and record_import's report after the job's head.

import { describe, expect, it } from 'vitest';

import type { Job } from '@fractonica/protocol';

import { bytes, pairingQr, recordLine, utc } from '../src/render-records.ts';
import { renderResult } from '../src/render.ts';

const ok = (data: unknown) => ({ ok: true as const, cursor: '', data });
const out = (op: string, data: unknown) => renderResult(op, ok(data)).out;

const HASH = 'ab'.repeat(32);
const ENTRY = {
  id: 'entry-1',
  kind: 'journal.entry',
  time: 1791460800.25,
  end: null,
  zone: 'Europe/Kyiv',
  data: { emoji: '🌙', title: 'Night walk', markdown: 'Saw the moon rise\nover the river' },
  text: null,
  tags: ['walk', 'sky:full-moon'],
  blobs: [{ hash: HASH, type: 'image/jpeg', size: 2_400_000, role: 'photo' }],
  created: 1791460800,
  updated: 1791460900,
  deleted: false,
  source: 'c_phone',
  editor: 'c_local',
  rev: 7,
  fx: { stamp: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι', clock: '34η 29ι 8λ', pentad: { index: 1, name: 'Pentad II', short: '⬠II', helion: 2 }, helion: { number: 34, name: 'Jesse' } },
};
const READING = { ...ENTRY, id: 'temp:1', kind: 'sensor.temperature', zone: null, data: { celsius: 21.5 }, tags: [], blobs: [], source: 'c_thermo', editor: 'c_thermo', rev: 8, fx: { stamp: null, clock: null, pentad: null, helion: null } };
const GONE = { ...ENTRY, id: 'gone', data: {}, tags: [], blobs: [], deleted: true, rev: 9 };

describe('fr records output', () => {
  it('formats a time, a size and the first line of a record', () => {
    expect(utc(1791460800.25)).toBe('2026-10-08 12:00:00Z');
    expect(utc(null)).toBe('-');
    expect([bytes(0), bytes(1023), bytes(1536), bytes(2_400_000), bytes(8.6 * 1024 ** 3), bytes(undefined)]).toEqual(['0 B', '1023 B', '1.5 KB', '2.3 MB', '8.6 GB', '-']);
    expect(recordLine(ENTRY)).toBe('🌙 Night walk');
    expect(recordLine({ data: { markdown: 'first line\nsecond' } })).toBe('first line');
    expect(recordLine({ data: {}, text: 'own text' })).toBe('own text');
    expect(recordLine(READING)).toBe('{"celsius":21.5}');
    expect(recordLine({ data: {} })).toBe('');
    expect(recordLine({ data: { title: 'x'.repeat(100) } }, 10)).toBe('xxxxxxxxx…');
  });

  it('prints a list as one line a record, with the stamp the hub gave it', () => {
    expect(out('record_list', { records: [ENTRY, READING], cursor: 'abc', more: true })).toBe(
      [
        'TIME (UTC)            STAMP                        KIND                ID       ',
        '2026-10-08 12:00:00Z  α#6 β#4 γ#4 δ#2 ε#7 34η 29ι  journal.entry       entry-1  🌙 Night walk [1 file]',
        '2026-10-08 12:00:00Z  -                            sensor.temperature  temp:1   {"celsius":21.5}',
        '(more: --cursor abc)',
      ]
        .map((l) => l.trimEnd())
        .join('\n'),
    );
    expect(out('record_list', { records: [], cursor: null, more: false })).toBe('no records');
  });

  it('prints the change feed with change numbers and tombstones, and search results with their score', () => {
    const feed = out('record_changes', { changes: [ENTRY, GONE], cursor: 9, more: false }).split('\n');
    expect(feed[0]).toMatch(/^REV  TIME \(UTC\)/);
    expect(feed[1]).toMatch(/^7 {4}2026-10-08 12:00:00Z .* journal\.entry {2}entry-1 {2}🌙 Night walk \[1 file\]$/);
    expect(feed[2]).toMatch(/^9 .* gone {5}\(deleted\)$/);
    expect(feed[3]).toBe('(cursor 9)');
    expect(out('record_changes', { changes: [], cursor: 9, more: false })).toBe('no changes (cursor 9)');
    // The epoch is printed with the cursor: both go back in the next call (--after 9 --epoch e_…).
    expect(out('record_changes', { changes: [], cursor: 9, more: true, epoch: 'e_01KD0000000000000000000000' })).toBe('no changes (cursor 9, epoch e_01KD0000000000000000000000, more)');
    const found = out('record_search', { mode: 'semantic', results: [{ record: ENTRY, score: 0.8123, part: `blob:${HASH}` }, { record: READING, score: 0.5, part: 'record' }] }).split('\n');
    expect(found[1]).toMatch(/^0\.81 {3}2026-10-08 12:00:00Z .*entry-1 {2}🌙 Night walk \[1 file\] {2}\(matched a file: abababababab\)$/);
    expect(found[2]).toMatch(/^0\.50 .*temp:1/);
    expect(found.at(-1)).toBe('(semantic search)');
    expect(out('record_search', { mode: 'keyword', results: [] })).toBe('no results (keyword search)');
  });

  it('prints one record in full: get, put, rm', () => {
    expect(out('record_get', ENTRY)).toBe(
      [
        'entry-1  journal.entry  rev 7',
        '  time     2026-10-08 12:00:00Z (Europe/Kyiv)',
        '  stamp    α#6 β#4 γ#4 δ#2 ε#7 34η 29ι, Helion 34 Jesse, Pentad II',
        '  tags     walk, sky:full-moon',
        '  emoji    🌙',
        '  title    Night walk',
        '  markdown Saw the moon rise',
        '           over the river',
        '  file     photo image/jpeg 2.3 MB abababababab',
        '  written  2026-10-08 12:01:40Z by c_local (made by c_phone)',
      ].join('\n'),
    );
    expect(out('record_get', { ...READING, end: 1791460860, text: 'studio' })).toContain('  time     2026-10-08 12:00:00Z to 2026-10-08 12:01:00Z\n  text     studio\n  celsius  21.5\n  written  2026-10-08 12:01:40Z by c_thermo');
    expect(out('record_put', { created: true, changed: true, record: READING }).split('\n')[0]).toBe('created temp:1  sensor.temperature  rev 8');
    expect(out('record_put', { created: false, changed: true, record: READING })).toMatch(/^replaced temp:1/);
    expect(out('record_put', { created: false, changed: false, record: READING })).toMatch(/^unchanged temp:1/);
    expect(out('record_delete', { record: GONE }).split('\n')[0]).toBe('deleted gone  journal.entry  (deleted)  rev 9');
  });

  it('prints the kinds, the status of the store, and a retry', () => {
    expect(out('record_kinds', { kinds: [{ kind: 'journal.entry', count: 611, first: 1700000000, last: 1791460800, sources: [{ id: 'c_phone', name: 'iPhone', count: 600 }, { id: 'c_mac', name: 'Mac', count: 11 }] }] })).toBe(
      ['KIND           RECORDS  FIRST (UTC)           LAST (UTC)            BY', 'journal.entry  611      2023-11-14 22:13:20Z  2026-10-08 12:00:00Z  iPhone 600, Mac 11'].join('\n'),
    );
    const status = {
      state: 'open',
      dir: '/h/records',
      port: 7424,
      url: 'http://192.0.2.10:7424',
      advert: { state: 'registered', name: 'Fractonica bench' },
      store_id: 'h_01JZ',
      records: 616,
      tombstones: 33,
      rev: 2210,
      clients: 7,
      blobs: 256,
      blob_bytes: 8.6 * 1024 ** 3,
      worker: { connected: true, model: 'test/model', device: 'mps', records: 600, vectors: 1400, queue: { queued: 2, leased: 0, parked: 1, queries: 0 }, parked: [{ record: 'e9', error: 'cannot decode' }] },
    };
    expect(out('record_status', status)).toBe(
      [
        'record store: open, 616 records, 33 deleted, 256 files (8.6 GB), rev 2210',
        '  folder /h/records',
        '  client port: 7424, http://192.0.2.10:7424, advertised as "Fractonica bench"',
        '  clients: 7',
        '  worker: connected, model test/model on mps, 2 queued, 1 parked, 1400 vectors of 600 records',
        '    parked: e9: cannot decode',
      ].join('\n'),
    );
    expect(out('record_status', { ...status, port: null, url: null, listen_error: 'listen EADDRINUSE', advert: { state: 'off' }, worker: { connected: false, model: 'm', queue: { queued: 0, parked: 0 }, parked: [] } })).toContain(
      '  client port: not listening (listen EADDRINUSE)\n  clients: 7\n  worker: not connected, model m, 0 queued, 0 parked',
    );
    expect(out('record_status', { ...status, advert: { state: 'off' } })).toContain('http://192.0.2.10:7424, not advertised');
    const https = { port: 7425, url: 'https://desk.local:7425', names: ['desk.local', '192.0.2.10'], until: '2029-03-24T00:00:00.000Z', fingerprint: 'AB:CD' };
    expect(out('record_status', { ...status, https })).toContain('\n  https: 7425, https://desk.local:7425, certificate until 2029-03-24\n  clients: 7');
    expect(out('record_status', { ...status, https: { port: null, url: null, error: 'the clock is not set' } })).toContain('\n  https: not listening (the clock is not set)\n');
    expect(out('client_cert', https)).toBe('https: 7425, https://desk.local:7425, certificate until 2029-03-24\n  good for: desk.local, 192.0.2.10\n  SHA-256 of the root a device installs: AB:CD');
    expect(out('client_cert', { ...https, trusted: 'now' })).toMatch(/this Mac trusts it now[^]*to undo it: Keychain Access/);
    expect(out('client_cert', { ...https, trusted: 'before' })).toMatch(/already: nothing was changed/);
    expect(out('record_status', { state: 'failed', error: 'file is not a database', dir: '/h/records', port: null, url: null })).toBe('record store: failed (file is not a database)\n  folder /h/records');
    expect(out('record_retry', { requeued: 1 })).toBe('1 parked job put back in the queue');
    expect(out('record_retry', { requeued: 0 })).toBe('0 parked jobs put back in the queue');
  });

  it('prints clients and a pairing code, never a token', () => {
    const now = Date.now() / 1000;
    const phone = { id: 'c_phone', name: 'iPhone', kind: 'device', platform: 'iOS 26.1', scopes: ['read', 'write', 'search'], kinds: ['*'], created: 1, lastSeen: now - 120, records: 600, node: { device_id: '02a0b1c2d3e4', alias: 'iphone', addr: 4 } };
    const old = { id: 'c_old', name: 'Old Mac', kind: 'device', platform: null, scopes: ['read'], kinds: ['journal.*'], created: 1, lastSeen: 5, revoked: 1791460800, records: 3 };
    const local = { id: 'c_local', name: 'This hub', kind: 'service', platform: null, scopes: ['read', 'write', 'search', 'worker', 'admin'], kinds: ['*'], created: 1, lastSeen: null, records: 0 };
    expect(out('client_list', { clients: [phone, old, local] })).toBe(
      [
        'ID       NAME      KIND     SCOPES                          KINDS      RECORDS  DEVICE  SEEN',
        'c_phone  iPhone    device   read,write,search               *          600      iphone  2 min ago',
        'c_old    Old Mac   device   read                            journal.*  3        -       revoked 2026-10-08 12:00:00Z',
        'c_local  This hub  service  read,write,search,worker,admin  *          0        -       never',
      ].join('\n'),
    );
    expect(out('client_update', { ...phone, scopes: ['read'] })).toBe('c_phone iPhone (device): read; kinds *; device iphone');
    expect(out('client_revoke', old)).toBe('revoked: c_old Old Mac (device): read; kinds journal.*; revoked 2026-10-08 12:00:00Z');
    const link = 'fractonica://pair?hub=http%3A%2F%2F192.0.2.10%3A7424&code=ABCD-EFGH';
    expect(out('pairing_make', { code: 'ABCD-EFGH', expires: now + 600, url: 'http://192.0.2.10:7424', link })).toBe(
      ['code ABCD-EFGH (good for 10 min)', '  hub  http://192.0.2.10:7424', `  link ${link}`, '  the app, script or worker gives the code to the hub once and gets its own token'].join('\n'),
    );
    expect(out('pairing_make', { code: 'ABCD-EFGH', expires: now + 86400 * 2, url: 'u', link })).toContain('(good for 48 h)');
    expect(out('pairing_make', { code: 'ABCD-EFGH', expires: now + 30, url: 'u', link })).toContain('(good for 30 s)');
    // for a browser (design web-device-w1): the address that opens and pairs it, and the same by number
    const page = 'http://hub.local:7424/device#code=ABCD-EFGH';
    const browser = out('pairing_make', { code: 'ABCD-EFGH', expires: now + 600, url: 'u', link, page, page_addr: 'http://192.0.2.10:7424/device#code=ABCD-EFGH' });
    expect(browser).toContain(`  open ${page}\n  or   http://192.0.2.10:7424/device#code=ABCD-EFGH`);
    expect(browser).not.toContain('fractonica://');
    expect(pairingQr({ code: 'ABCD-EFGH', link, page })).not.toBe(pairingQr({ code: 'ABCD-EFGH', link }));
    expect(pairingQr({ code: 'ABCD-EFGH', link, page })).toContain('camera');
  });

  it('prints record_import as the job head and its report', () => {
    const report = { from: '/data/journal', mode: 'identity', dry_run: false, records: { read: 649, written: 649, kept: 0 }, blobs: { read: 256, copied: 255, present: 0, missing: 1, bytes: 8.6 * 1024 ** 3 }, clients: { read: 7, written: 7 }, vectors: 1400, rev: 2210, warnings: ['1 files the journal lists are not in the folder'] };
    const job = { job_id: 'j_abc', kind: 'records', status: 'completed', targets: [], created_at: 't', progress: { pct: 100 }, result: report } as unknown as Job;
    expect(out('record_import', job)).toBe(
      [
        'j_abc records completed 100%',
        "identity import (this store takes the journal hub's id, change numbers and tokens)",
        '  records: 649 written, 0 kept as they are here, of 649',
        '  files:   255 taken (8.6 GB), 0 here already, 1 missing, of 256',
        '  clients: 7 added of 7; vectors: 1400; rev 2210',
        '  warning: 1 files the journal lists are not in the folder',
      ].join('\n'),
    );
    const dry = out('record_import', { ...job, result: { ...report, mode: 'merge', dry_run: true, warnings: [] } });
    expect(dry).toContain('dry run, nothing written: merge (records join by the last-writer rule)\n  records: 649 to write');
    expect(dry).toContain('255 to take');
    // A failed import is the job's own error lines.
    const failed = renderResult('record_import', ok({ ...job, status: 'failed', result: undefined, error: { code: 'INVALID_ARGS', message: 'this store already has 3 records', retryable: false } }));
    expect(failed.out).toContain('j_abc records failed');
    expect(failed.out).toContain('this store already has 3 records');
  });
});
