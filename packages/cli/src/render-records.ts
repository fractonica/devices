// Human rendering of `fr records …` (design unify-u1 D4, spec 12-13): a record as one line (its time, the Fractonica
// reading the hub's temporal core gave it, its kind, id and a first line of what it says), lists and the change feed
// as such lines, the store's status, the clients, a pairing code, and record_import's report (a records job).
// render.ts dispatches here. `--json` prints the Result as it is.

import { qrEncode, qrText } from './qr.ts';

export type Row = Record<string, unknown>;

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);

export function aligned(head: string[], cells: string[][]): string[] {
  const w = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  return [head, ...cells].map((c) => c.map((x, i) => (i === c.length - 1 ? x : x.padEnd(w[i]))).join('  ').trimEnd());
}

/** The largest QR code `fr records pair` draws: 57 modules a side, 67 columns with its quiet zone and indent. */
const PAIRING_QR_MAX_VERSION = 10;

/**
 * A pairing link as a QR code under the code (design unify-u1 round 3), for the app's scanner: `fr records pair` on a
 * terminal. The text is the link itself, so a scan and a typed code redeem the same thing. Empty for a link that
 * would need a larger code than a terminal shows well; one line of words when the terminal is too narrow.
 */
export function pairingQr(data: unknown, opts: { color?: boolean; columns?: number } = {}): string {
  const page = (data as Row | null)?.page; // a browser opens it; an app reads the other link
  const link = typeof page === 'string' ? page : (data as Row | null)?.link;
  const code = typeof link === 'string' && link ? qrEncode(link, 'M', PAIRING_QR_MAX_VERSION) : null;
  if (!code) {
    return '';
  }
  const lines = qrText(code, { color: opts.color });
  const width = code.size + 8 + 2;
  if (opts.columns !== undefined && opts.columns < width) {
    return `  (the QR code needs a terminal ${width} columns wide; this one has ${opts.columns})`;
  }
  return ['', page ? '  or scan this with the device’s camera:' : '  or scan this with the app:', '', ...lines.map((l) => `  ${l}`)].join('\n');
}

/** Unix seconds as UTC to the second: `2026-10-08 12:00:00Z`; `-` for none. */
export function utc(seconds: unknown): string {
  if (!isNum(seconds)) {
    return '-';
  }
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? '-' : d.toISOString().slice(0, 19).replace('T', ' ') + 'Z';
}

export function bytes(n: unknown): string {
  if (!isNum(n)) {
    return '-';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 || v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function ago(seconds: unknown, now = Date.now() / 1000): string {
  if (!isNum(seconds)) {
    return 'never';
  }
  const d = Math.max(0, now - seconds);
  return d < 90 ? `${Math.round(d)} s ago` : d < 5400 ? `${Math.round(d / 60)} min ago` : d < 129_600 ? `${Math.round(d / 3600)} h ago` : `${Math.round(d / 86400)} d ago`;
}

/** The first line of what a record says: its title, else its text, else its data, cut to `max` characters. */
export function recordLine(r: Row, max = 72): string {
  const data = (r.data ?? {}) as Row;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const title = [str(data.emoji), str(data.title)].filter(Boolean).join(' ');
  const body = str(data.markdown) || str(data.text) || str(r.text) || str(data.transcript);
  let text = title || body.split('\n')[0];
  if (!text) {
    const keys = Object.keys(data);
    text = keys.length ? JSON.stringify(data) : '';
  }
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

/** One record, one line: time, stamp, kind, id, what it says; a tombstone says `deleted`. */
function recordCells(r: Row): string[] {
  const fx = r.fx as { stamp?: string | null } | null | undefined;
  const files = rows(r.blobs).length;
  const say = r.deleted ? '(deleted)' : [recordLine(r), files ? `[${files} file${files === 1 ? '' : 's'}]` : ''].filter(Boolean).join(' ');
  return [utc(r.time), fx?.stamp ?? '-', String(r.kind), String(r.id), say];
}

function recordTable(list: Row[]): string[] {
  return list.length ? aligned(['TIME (UTC)', 'STAMP', 'KIND', 'ID', ''], list.map(recordCells)) : [];
}

function renderList(r: Row): string {
  const list = rows(r.records);
  if (!list.length) {
    return 'no records';
  }
  return [...recordTable(list), ...(r.more ? [`(more: --cursor ${String(r.cursor)})`] : [])].join('\n');
}

function renderChanges(r: Row): string {
  const list = rows(r.changes);
  // The epoch goes back with the cursor (`--after 9 --epoch e_…`): the store then refuses a cursor that is not its own.
  const tail = `(cursor ${String(r.cursor)}${r.epoch ? `, epoch ${String(r.epoch)}` : ''}${r.more ? ', more' : ''})`;
  if (!list.length) {
    return `no changes ${tail}`;
  }
  const cells = list.map((x) => [String(x.rev), ...recordCells(x)]);
  return [...aligned(['REV', 'TIME (UTC)', 'STAMP', 'KIND', 'ID', ''], cells), tail].join('\n');
}

function renderSearch(r: Row): string {
  const list = rows(r.results);
  if (!list.length) {
    return `no results (${String(r.mode)} search)`;
  }
  const cells = list.map((x) => [isNum(x.score) ? x.score.toFixed(2) : '-', ...recordCells(x.record as Row), typeof x.part === 'string' && x.part.startsWith('blob:') ? `(matched a file: ${x.part.slice(5, 17)})` : '']);
  return [...aligned(['SCORE', 'TIME (UTC)', 'STAMP', 'KIND', 'ID', '', ''], cells), `(${String(r.mode)} search)`].join('\n');
}

/** A whole record: the head line, then each field that is set. */
export function renderRecord(r: Row): string {
  const fx = r.fx as { stamp?: string | null; clock?: string | null; pentad?: { name?: string } | null; helion?: { number?: number; name?: string } | null } | null | undefined;
  const lines = [`${String(r.id)}  ${String(r.kind)}${r.deleted ? '  (deleted)' : ''}  rev ${String(r.rev)}`];
  const add = (k: string, v: string) => lines.push(`  ${k.padEnd(8)} ${v}`);
  add('time', `${utc(r.time)}${isNum(r.end) ? ` to ${utc(r.end)}` : ''}${typeof r.zone === 'string' ? ` (${r.zone})` : ''}`);
  if (fx?.stamp) {
    add('stamp', [fx.stamp, fx.helion?.name ? `Helion ${String(fx.helion.number)} ${fx.helion.name}` : '', fx.pentad?.name ?? ''].filter(Boolean).join(', '));
  }
  if (typeof r.text === 'string' && r.text) {
    add('text', r.text);
  }
  if (Array.isArray(r.tags) && r.tags.length) {
    add('tags', (r.tags as string[]).join(', '));
  }
  const data = (r.data ?? {}) as Row;
  for (const [k, v] of Object.entries(data)) {
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    const [first, ...rest] = text.split('\n');
    add(k, first);
    for (const line of rest) {
      lines.push(`           ${line}`);
    }
  }
  for (const b of rows(r.blobs)) {
    add('file', `${String(b.role)} ${String(b.type)} ${bytes(b.size)} ${String(b.hash).slice(0, 12)}`);
  }
  add('written', `${utc(r.updated)} by ${String(r.editor)}${r.editor === r.source ? '' : ` (made by ${String(r.source)})`}`);
  return lines.join('\n');
}

function renderPut(r: Row): string {
  const rec = r.record as Row;
  const what = r.created ? 'created' : r.changed ? 'replaced' : 'unchanged';
  return `${what} ${renderRecord(rec)}`;
}

function renderKinds(r: Row): string {
  const list = rows(r.kinds);
  if (!list.length) {
    return 'no records';
  }
  const cells = list.map((k) => [
    String(k.kind),
    String(k.count),
    utc(k.first),
    utc(k.last),
    rows(k.sources)
      .map((s) => `${String(s.name ?? s.id)} ${String(s.count)}`)
      .join(', '),
  ]);
  return aligned(['KIND', 'RECORDS', 'FIRST (UTC)', 'LAST (UTC)', 'BY'], cells).join('\n');
}

/** The client port over https in a line (design web-device-w1 §2). */
function httpsLine(h: Row): string {
  return h.port === null || h.port === undefined ? `not listening${h.error ? ` (${String(h.error)})` : ''}` : `${String(h.port)}, ${String(h.url)}, certificate until ${String(h.until).slice(0, 10)}`;
}

function renderCert(h: Row): string {
  const names = (h.names as string[] | undefined) ?? [];
  return [
    `https: ${httpsLine(h)}`,
    ...(names.length ? [`  good for: ${names.join(', ')}`] : []),
    ...(h.fingerprint ? [`  SHA-256 of the root a device installs: ${String(h.fingerprint)}`] : []),
    ...(h.trusted === 'now' ? ['  this Mac trusts it now: load the page again (a browser may have to be started again)'] : h.trusted === 'before' ? ['  this Mac trusts it already: nothing was changed'] : []),
    ...(h.trusted ? ['  to undo it: Keychain Access › login › Certificates › the one called “Fractonica hub …” › delete'] : []),
  ].join('\n');
}

function renderStatus(r: Row): string {
  if (r.state !== 'open') {
    return [`record store: ${String(r.state)}${r.error ? ` (${String(r.error)})` : ''}`, `  folder ${String(r.dir)}`].join('\n');
  }
  const advert = r.advert as { state?: string; name?: string; error?: string } | undefined;
  const w = (r.worker ?? {}) as Row;
  const queue = (w.queue ?? { queued: w.queued, parked: w.parked }) as Row;
  const lines = [
    `record store: open, ${String(r.records)} records, ${String(r.tombstones)} deleted, ${String(r.blobs)} files (${bytes(r.blob_bytes)}), rev ${String(r.rev)}`,
    `  folder ${String(r.dir)}`,
    r.port === null || r.port === undefined
      ? `  client port: not listening${r.listen_error ? ` (${String(r.listen_error)})` : ''}`
      : `  client port: ${String(r.port)}, ${String(r.url)}${advert?.state === 'registered' ? `, advertised as "${String(advert.name)}"` : advert?.state === 'retrying' ? `, advert not registered${advert.error ? ` (${advert.error})` : ''}` : ', not advertised'}`,
    ...(r.https ? [`  https: ${httpsLine(r.https as Row)}`] : []),
    `  clients: ${String(r.clients)}`,
    `  worker: ${w.connected ? 'connected' : 'not connected'}${w.model ? `, model ${String(w.model)}` : ''}${w.device ? ` on ${String(w.device)}` : ''}, ${String(queue.queued ?? 0)} queued, ${String(queue.parked ?? 0)} parked${isNum(w.vectors) ? `, ${w.vectors} vectors of ${String(w.records)} records` : ''}`,
  ];
  for (const p of rows(w.parked)) {
    lines.push(`    parked: ${String(p.record)}: ${String(p.error)}`);
  }
  return lines.join('\n');
}

/** The device a client is, by its name in the fleet (`fr devices ls`), or `-`. */
const deviceOf = (c: Row): string => (c.node ? String((c.node as Row).alias) : '-');

function clientCells(c: Row): string[] {
  return [
    String(c.id),
    String(c.name),
    String(c.kind),
    (c.scopes as string[] | undefined)?.join(',') ?? '-',
    (c.kinds as string[] | undefined)?.join(',') ?? '-',
    isNum(c.records) ? String(c.records) : '-',
    deviceOf(c),
    isNum(c.revoked) ? `revoked ${utc(c.revoked)}` : ago(c.lastSeen),
  ];
}

function renderClients(r: Row): string {
  const list = rows(r.clients);
  return list.length ? aligned(['ID', 'NAME', 'KIND', 'SCOPES', 'KINDS', 'RECORDS', 'DEVICE', 'SEEN'], list.map(clientCells)).join('\n') : 'no clients';
}

function renderClient(c: Row): string {
  return `${String(c.id)} ${String(c.name)} (${String(c.kind)}): ${(c.scopes as string[]).join(', ') || 'no scope'}; kinds ${(c.kinds as string[]).join(', ')}${c.node ? `; device ${deviceOf(c)}` : ''}${isNum(c.revoked) ? `; revoked ${utc(c.revoked)}` : ''}`;
}

function renderPairing(r: Row): string {
  const left = isNum(r.expires) ? Math.max(0, Math.round(r.expires - Date.now() / 1000)) : null;
  const life = left === null ? '' : left >= 5400 ? ` (good for ${Math.round(left / 3600)} h)` : left >= 90 ? ` (good for ${Math.round(left / 60)} min)` : ` (good for ${left} s)`;
  if (typeof r.page === 'string') {
    return [
      `code ${String(r.code)}${life}`,
      `  open ${r.page}`,
      ...(typeof r.page_addr === 'string' ? [`  or   ${r.page_addr}   (a device that does not know .local names)`] : []),
      '  in the browser that is to be a device: it pairs by itself, then one press on START',
    ].join('\n');
  }
  return [`code ${String(r.code)}${life}`, `  hub  ${String(r.url)}`, `  link ${String(r.link)}`, '  the app, script or worker gives the code to the hub once and gets its own token'].join('\n');
}

/** record_import's report: the line after the job's head. */
export function renderImport(r: Row): string {
  const rec = (r.records ?? {}) as Row;
  const blobs = (r.blobs ?? {}) as Row;
  const clients = (r.clients ?? {}) as Row;
  const lines = [
    `${r.dry_run ? 'dry run, nothing written: ' : ''}${r.mode === 'identity' ? 'identity import (this store takes the journal hub\'s id, change numbers and tokens)' : 'merge (records join by the last-writer rule)'}`,
    `  records: ${String(rec.written)} ${r.dry_run ? 'to write' : 'written'}, ${String(rec.kept)} kept as they are here, of ${String(rec.read)}`,
    `  files:   ${String(blobs.copied)} ${r.dry_run ? 'to take' : 'taken'} (${bytes(blobs.bytes)}), ${String(blobs.present)} here already, ${String(blobs.missing)} missing, of ${String(blobs.read)}`,
    `  clients: ${String(clients.written)} ${r.dry_run ? 'to add' : 'added'} of ${String(clients.read)}; vectors: ${String(r.vectors)}; rev ${String(r.rev)}`,
  ];
  for (const w of (r.warnings as string[] | undefined) ?? []) {
    lines.push(`  warning: ${w}`);
  }
  return lines.join('\n');
}

export function recordsRenderer(op: string): ((r: Row) => string) | null {
  switch (op) {
    case 'record_status':
      return renderStatus;
    case 'record_list':
      return renderList;
    case 'record_get':
      return renderRecord;
    case 'record_put':
      return renderPut;
    case 'record_delete':
      return (r) => `deleted ${renderRecord(r.record as Row)}`;
    case 'record_changes':
      return renderChanges;
    case 'record_kinds':
      return renderKinds;
    case 'record_search':
      return renderSearch;
    case 'record_retry':
      return (r) => `${String(r.requeued)} parked job${r.requeued === 1 ? '' : 's'} put back in the queue`;
    case 'client_list':
      return renderClients;
    case 'client_update':
      return renderClient;
    case 'client_revoke':
      return (r) => `revoked: ${renderClient(r)}`;
    case 'pairing_make':
      return renderPairing;
    case 'client_cert':
      return renderCert;
    default:
      return null;
  }
}
