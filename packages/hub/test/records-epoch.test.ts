// The epoch of a feed cursor (design unify-u1 round 2, spec 12 §12.6): a client sends the epoch it got with its
// cursor, and the store refuses a cursor that is not from its own history. The cases are the ones a client cannot
// see by itself: a store put back from an older copy, also once it has moved past the client's cursor.

import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { RECORDS_DB } from '../src/records/store.ts';
import { closeTestHubs, pairClient, rec, testHub } from './records-util.ts';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'fr-records-epoch-'));
  dirs.push(d);
  return d;
};

afterEach(async () => {
  await closeTestHubs();
  for (const d of dirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

const EPOCH = /^e_[0-9A-Z]{26}$/;

describe('records: the epoch of a cursor', () => {
  it('the feed answers an epoch; a cursor with its epoch is taken, one of another store is refused, from 0 nothing is', async () => {
    const h = await testHub();
    for (let i = 0; i < 3; i++) {
      await h.admin.put(`/v1/records/r${i}`, rec());
    }
    const all = (await h.admin.get('/v1/changes')).body;
    expect(all).toMatchObject({ cursor: 3, more: false });
    expect(all.epoch).toMatch(EPOCH);
    expect(h.store.epoch()).toBe(all.epoch);
    expect(h.store.counts().epoch).toBe(all.epoch);

    // Every page of one read carries the same epoch, and each cursor is good with it.
    const p1 = (await h.admin.get(`/v1/changes?limit=2&epoch=${all.epoch}`)).body;
    expect(p1).toMatchObject({ cursor: 2, more: true, epoch: all.epoch });
    const p2 = await h.admin.get(`/v1/changes?after=${p1.cursor}&epoch=${p1.epoch}`);
    expect(p2.status).toBe(200);
    expect(p2.body.changes.map((r: { id: string }) => r.id)).toEqual(['r2']);

    // An epoch this store never had.
    const foreign = await h.admin.get('/v1/changes?after=3&epoch=e_00000000000000000000000000');
    expect(foreign.status).toBe(410);
    expect(foreign.body.error).toMatchObject({ code: 'gone', details: { epoch: all.epoch, rev: 3 } });
    expect(foreign.body.error.message).toContain('from 0');
    // A cursor past the newest change cannot be from this epoch either.
    expect((await h.admin.get(`/v1/changes?after=4&epoch=${all.epoch}`)).status).toBe(410);
    // From 0 no history is claimed, whatever the epoch; and a held request checks before it waits.
    expect((await h.admin.get('/v1/changes?after=0&epoch=e_00000000000000000000000000')).body.changes).toHaveLength(3);
    const t0 = Date.now();
    expect((await h.admin.get('/v1/changes?after=3&epoch=nope&wait=10')).status).toBe(410);
    expect(Date.now() - t0).toBeLessThan(2000);
    // Without an epoch the feed answers as the journal hub does: its clients send none.
    expect((await h.admin.get('/v1/changes?after=3')).body).toEqual({ changes: [], cursor: 3, more: false, epoch: all.epoch });
    expect((await h.admin.get('/v1/changes?after=9')).body).toMatchObject({ changes: [], cursor: 9 });

    // A client of few kinds: its cursor covers what the filter left out, and is good all the same.
    const sensors = await pairClient(h, { scopes: ['read'], kinds: ['sensor.*'] });
    const s = (await sensors.get('/v1/changes')).body;
    expect(s).toMatchObject({ changes: [], cursor: 3, epoch: all.epoch });
    expect((await sensors.get(`/v1/changes?after=3&epoch=${s.epoch}`)).status).toBe(200);
  });

  it('a hub that stops and starts begins a new epoch, and the cursors of the earlier ones stay good', async () => {
    const dir = temp();
    let h = await testHub({ dir });
    await h.admin.put('/v1/records/a', rec());
    await h.admin.put('/v1/records/b', rec());
    const first = (await h.admin.get('/v1/changes')).body;
    await h.close();

    h = await testHub({ dir });
    const second = (await h.admin.get(`/v1/changes?after=${first.cursor}&epoch=${first.epoch}`)).body;
    expect(second).toMatchObject({ changes: [], cursor: 2, more: false });
    expect(second.epoch).toMatch(EPOCH);
    expect(second.epoch).not.toBe(first.epoch);
    await h.admin.put('/v1/records/c', rec());
    // A client that was away for two starts of the hub still holds a cursor of the first epoch.
    await h.close();
    h = await testHub({ dir });
    const third = await h.admin.get(`/v1/changes?after=${first.cursor}&epoch=${first.epoch}`);
    expect(third.status).toBe(200);
    expect(third.body.changes.map((r: { id: string }) => r.id)).toEqual(['c']);
    expect(third.body.epoch).not.toBe(second.epoch);
    expect((await h.admin.get(`/v1/changes?after=3&epoch=${second.epoch}`)).status).toBe(200);
    // What the first epoch never showed: a cursor past its end.
    expect((await h.admin.get(`/v1/changes?after=3&epoch=${first.epoch}`)).status).toBe(410);
    expect((h.store.db.prepare('SELECT count(*) n FROM epochs').get() as { n: number }).n).toBe(3);
  });

  it('a store put back from an older copy refuses the cursors it no longer has, also once it has moved past them', async () => {
    const dir = temp();
    const copy = temp();
    let h = await testHub({ dir });
    for (let i = 0; i < 3; i++) {
      await h.admin.put(`/v1/records/r${i}`, rec());
    }
    const early = (await h.admin.get('/v1/changes')).body; // cursor 3
    await h.close();
    cpSync(dir, copy, { recursive: true }); // the backup

    h = await testHub({ dir });
    await h.admin.put('/v1/records/r3', rec());
    await h.admin.put('/v1/records/r4', rec());
    const late = (await h.admin.get('/v1/changes')).body; // cursor 5, in an epoch the backup never had
    expect(late.cursor).toBe(5);
    await h.close();

    rmSync(dir, { recursive: true, force: true });
    cpSync(copy, dir, { recursive: true }); // the restore
    h = await testHub({ dir });
    const refused = await h.admin.get(`/v1/changes?after=${late.cursor}&epoch=${late.epoch}`);
    expect(refused.status).toBe(410);
    expect(refused.body.error).toMatchObject({ code: 'gone', details: { rev: 3 } });
    // A cursor from before the copy was made is still part of this store's history.
    const kept = await h.admin.get(`/v1/changes?after=${early.cursor}&epoch=${early.epoch}`);
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({ changes: [], cursor: 3 });

    // The store moves past the lost cursor with other records under the same change numbers.
    for (let i = 0; i < 4; i++) {
      await h.admin.put(`/v1/records/other${i}`, rec());
    }
    expect(h.store.maxRev()).toBe(7);
    // Without the epoch the hub looks healthy and the client misses records 4 and 5 (the gap this closes).
    const blind = (await h.admin.get(`/v1/changes?after=${late.cursor}`)).body;
    expect(blind.changes.map((r: { id: string }) => r.id)).toEqual(['other2', 'other3']);
    // With it the client is told, reads from 0, and holds the store as it is.
    expect((await h.admin.get(`/v1/changes?after=${late.cursor}&epoch=${late.epoch}`)).status).toBe(410);
    const again = (await h.admin.get('/v1/changes?after=0')).body;
    expect(again.changes.map((r: { id: string }) => r.id)).toEqual(['r0', 'r1', 'r2', 'other0', 'other1', 'other2', 'other3']);
    expect((await h.admin.get(`/v1/changes?after=${again.cursor}&epoch=${again.epoch}`)).status).toBe(200);
  });

  it('a record the hub answered for and then lost: nothing is refused, and its change number goes to another record', async () => {
    // Why the client's rule of spec 12 §12.6 is "safe once the feed has carried it", and not "once the cursor has
    // reached its rev": the client's cursor is from before the copy, so it is part of the restored store's history.
    const dir = temp();
    const copy = temp();
    let h = await testHub({ dir });
    await h.admin.put('/v1/records/r0', rec());
    await h.admin.put('/v1/records/r1', rec());
    const held = (await h.admin.get('/v1/changes')).body; // the client's cursor: 2
    await h.close();
    cpSync(dir, copy, { recursive: true }); // the backup

    h = await testHub({ dir });
    const sent = rec();
    const answer = await h.admin.put('/v1/records/x', sent);
    expect([answer.status, answer.body.rev]).toEqual([201, 3]); // answered; the client has not read the feed since
    await h.close();

    rmSync(dir, { recursive: true, force: true });
    cpSync(copy, dir, { recursive: true }); // the restore
    h = await testHub({ dir });
    expect((await h.admin.get('/v1/records/x')).status).toBe(404);
    await h.admin.put('/v1/records/other', rec()); // another client writes first: this is change 3 now
    const read = await h.admin.get(`/v1/changes?after=${held.cursor}&epoch=${held.epoch}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ cursor: 3, more: false });
    expect(read.body.changes.map((r: { id: string }) => r.id)).toEqual(['other']); // the cursor is at 3, without x

    // The feed was read to its end and did not carry x: the client sends it again, and then the feed carries it.
    const again = await h.admin.put('/v1/records/x', sent);
    expect([again.status, again.body.rev]).toEqual([201, 4]);
    const told = (await h.admin.get(`/v1/changes?after=${read.body.cursor}&epoch=${read.body.epoch}`)).body;
    expect(told.changes.map((r: { id: string }) => r.id)).toEqual(['x']);
  });

  it('a copy made while the hub ran: the same epoch on both sides, told apart by where the copy ends', async () => {
    const dir = temp();
    const copy = temp();
    let h = await testHub({ dir });
    for (let i = 0; i < 3; i++) {
      await h.admin.put(`/v1/records/r${i}`, rec());
    }
    const early = (await h.admin.get('/v1/changes')).body; // cursor 3
    h.store.db.exec(`VACUUM INTO '${join(copy, RECORDS_DB)}'`); // a live backup, in the middle of the epoch
    await h.admin.put('/v1/records/r3', rec());
    await h.admin.put('/v1/records/r4', rec());
    const late = (await h.admin.get('/v1/changes')).body; // cursor 5, same epoch
    expect(late.epoch).toBe(early.epoch);
    await h.close();

    rmSync(dir, { recursive: true, force: true });
    cpSync(copy, dir, { recursive: true });
    h = await testHub({ dir });
    const refused = await h.admin.get(`/v1/changes?after=${late.cursor}&epoch=${late.epoch}`);
    expect(refused.status).toBe(410);
    expect(refused.body.error.message).toContain('went back');
    expect((await h.admin.get(`/v1/changes?after=${early.cursor}&epoch=${early.epoch}`)).status).toBe(200);
    await h.admin.put('/v1/records/x0', rec());
    await h.admin.put('/v1/records/x1', rec());
    await h.admin.put('/v1/records/x2', rec());
    expect((await h.admin.get(`/v1/changes?after=${late.cursor}&epoch=${late.epoch}`)).status).toBe(410);
    // The early cursor reads on from where the copy ended.
    const on = (await h.admin.get(`/v1/changes?after=${early.cursor}&epoch=${early.epoch}`)).body;
    expect(on.changes.map((r: { id: string }) => r.id)).toEqual(['x0', 'x1', 'x2']);
  });
});
