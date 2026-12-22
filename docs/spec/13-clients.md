# 13 — The client port

Port **7424** is where apps, scripts and workers on the network reach a hub's records ([12](12-records.md)). It is the
hub's fourth LAN port and the only one that signs its callers in: every client holds its own token, with its own
rights. The control API on 7420 stays on loopback and stays as it is.

A **client** here is a program, not a board. A board is a *device* and speaks the node protocol on 7421
([05](05-network.md)). An app can be both; that comes with the Swift package of design unify-u1, stage 3.

Code: `packages/hub/src/records/server.ts` (the port), `store.ts` (clients, pairing), `index.ts` (start, the advert).

## 13.1 The port

| | |
|---|---|
| Port | 7424/tcp (`--client-port`). A test hub (node port not 7421) takes any free port. |
| Bind | `0.0.0.0` (`--node-host`, as the node ports) |
| Protocol | plain HTTP/1.1 (`node:http`), every route under `/v1`. Any other path is `404`: no dashboard, no ops, no SDK. |
| Starts | with the hub, once the record store is open. `hub_status.records` has `port`, `url`, `listen_error`, `advert`. |

A failed bind does not stop the hub: `hub_status` warns, the ops still reach the store, and no client can. A store that
cannot be opened does not stop the hub either: its devices run, and the record ops answer `ENV_MISSING`.

**Conventions.**

- JSON in and out (`Content-Type: application/json; charset=utf-8`), except blob bodies.
- Times are Unix seconds as JSON numbers, fractions allowed, UTC.
- `Authorization: Bearer <token>` on every request except `GET /v1` and `POST /v1/pair`. Where a browser cannot set
  headers (`EventSource`, `<img>`, `<video>`), `GET /v1/events` and `GET`/`HEAD /v1/blobs/{hash}` also take the token
  as `?token=`. No other route does.
- Errors are a non-2xx status with
  ```json
  { "error": { "code": "conflict", "message": "the hub has a newer version", "details": { } } }
  ```
  | Status | `code` | |
  |---|---|---|
  | 400 | `bad_request` | a malformed request or record |
  | 401 | `unauthorized` | no token, or one that does not work (revoked) |
  | 403 | `forbidden` | a missing scope, a kind outside the client's, another client's record |
  | 404 | `not_found` | also a record or blob the client may not read |
  | 409 | `conflict` | the hub holds a newer version (`details.current`) |
  | 410 | `gone` | a feed cursor that is not from this store's history: read again from 0 ([12 §12.6](12-records.md)) |
  | 413 | `too_large` | a body over its limit |
  | 422 | `unprocessable` | a record that names missing blobs; bytes that are not their hash |
  | 429 | `rate_limited` | too many wrong pairing codes |
  | 503 | `unavailable` | no worker, or the hub is stopping; carries `Retry-After` |
  | 500 | `internal` | a fault of the hub. The message is fixed; the reason is in the hub's log (`client_port_error`). |
- Lists page with a `cursor`; `"more": true` says there is more to read.
- Fields a side does not know are ignored, by the hub and by clients. That is how the API grows.
- Body limits: a record 8 MiB (its `data` 1 MB), a batch 256 MiB, a worker's result 64 MiB, a blob 4 GiB, anything
  else 64 KiB to 1 MiB.
- CORS: preflights for `/v1/*` are answered with `Access-Control-Allow-Origin: *`. Tokens are bearer tokens, not
  cookies, so a page of another origin has nothing to ride on.

**`GET /v1`** needs no token. An app calls it to check an address before it pairs.

```json
{
  "hub": { "id": "h_01K8…", "name": "lab", "version": "0.1.0" },
  "api": 1,
  "embedding": { "model": "google/embeddinggemma-2", "dim": 768, "dims": [768, 512, 256, 128], "worker": false },
  "network": { "hub": "5d1c20a0b1c2", "name": "lab", "net_id": 41235, "node_port": 7421, "node_http_port": 7422 }
}
```

- `hub.id` is the **record store's** identity. An import of the journal hub's data keeps that hub's id
  ([12 §12.10](12-records.md)), so an app recognises its hub at the new address.
- `embedding.model` is the model of the stored vectors (`google/embeddinggemma-2` until a worker has reported one).
- `network` says which device network this hub serves: the hub's id and name there, the network's id, and the ports
  boards connect to. These are the facts a board's HELLO exchange carries; none is a secret. An app that wants to join
  as a device (stage 3) starts from them.

**Discovery.** On macOS the hub registers the port with Bonjour as `_fractonica-hub._tcp`, with TXT `path=/v1`,
`hub=<the hub's id>` and `name=<its name>`, next to the nodes' own `_fractonica._tcp` ([08 §8.10](08-hub.md)). An app
browses for it and then calls `GET /v1`. `hub_status.records.advert` has its state, and a lost advert is a warning.
A hub that runs with `--no-advert`, and a test hub, registers none: such a hub is given to the app by address (the
pairing link carries it).

## 13.2 Clients, scopes and kinds

A client is `{ id, name, kind, platform, scopes, kinds, created, lastSeen }`.

- `kind`: `device` (an app on a phone or a computer), `service` (a script, a logger, an MCP server), `worker` (the
  embedding worker), `browser` (a web page).
- `scopes`, any of:

  | Scope | Allows |
  |---|---|
  | `read` | list and get records, the change feed, blobs, vectors, the event stream |
  | `write` | create, replace and delete records; upload blobs |
  | `search` | `POST /v1/search`, `POST /v1/embed` |
  | `worker` | take embedding jobs and return vectors |
  | `admin` | manage clients and pairing codes; write any record |

- `kinds`: globs that limit `read` and `write` to record kinds, default `["*"]`. `"journal.*"` matches
  `journal.entry`. A write of a kind outside them is `403`; reads leave such records out without saying so.

`c_local` is the hub itself: kind `service`, every scope, no token. The ops write as it, so a record made with
`fr records put` has `source: "c_local"`. It can be renamed and cannot be revoked.

The hub keeps only the SHA-256 of a token. A token is shown once, to the client that redeems a pairing code; no op,
list or log carries one.

## 13.3 Pairing

Pairing turns a short one-time code into a long-lived token.

**1. Make a code** on the hub:

```sh
fr records pair --name "Phone" --scopes read --scopes write --scopes search
# code 7VJK-32PX (good for 10 min)
#   hub  http://192.0.2.10:7424
#   link fractonica://pair?hub=http%3A%2F%2F192.0.2.10%3A7424&code=7VJK-32PX
```

The op is `pairing_make` ([12 §12.11](12-records.md)). Defaults: scopes `read`, `write`, `search`; kinds `*`; 10
minutes (30 s to 30 days). `--kind` is the default kind of the client that redeems it. The `link` carries the hub's
LAN address so a phone can reach it, and is what a QR code holds; `--hub-url` puts another base URL in it, for a hub
reached another way. A client must ignore query parameters of the link it does not know.

On a terminal `fr records pair` draws the link as a QR code under these lines, for an app's scanner (version 5 for a
link with an IPv4 address, error-correction level M, black on white whatever the terminal's theme). The code's text
is the link and nothing else. It is not drawn into a pipe, with `--json`, in a terminal too narrow for it, or for a
link longer than 213 bytes; the code and the link are always printed.

Codes are 8 characters from `23456789ABCDEFGHJKMNPQRSTVWXYZ`, shown as `XXXX-XXXX`; input ignores case, `-` and
spaces. The hub keeps a code's hash, not the code.

A client with `admin` makes codes over the port too: **`POST /v1/pairings`** with `{ name, kind, scopes, kinds, ttl }`
→ `201 { code, expires, link }`.

**Delegated pairing.** A client without `admin` may make one kind of code: for a `service`, with at most its own `read`
and `write`, on kinds under `dispatch.` only, for 30 s to 1 hour (default 30 minutes). It needs `write`. Anything else
is `403` (`400` for a bad `ttl`). The journal app pairs its call dispatcher this way.

**2. Redeem it** from the client. **`POST /v1/pair`** needs no token:

```json
{ "code": "7vjk32px", "name": "Phone", "kind": "device", "platform": "iOS 26.1", "device": "6F1C0E2A-…" }
```

→ `201`

```json
{ "client": { "id": "c_01K8…", "name": "Phone", "kind": "device", "scopes": ["read", "write", "search"], "kinds": ["*"] },
  "token": "fxh_…",
  "hub": { "id": "h_01K8…", "name": "lab", "version": "0.1.0" } }
```

- `name` and `kind` in the body win over the code's. The scopes and kinds are the code's and cannot be widened.
- A code works once and expires.
- `device` is the app's stable install identifier. Pairing again with the same `device` replaces that client's token
  instead of adding a second client, so its records keep their `source`.
- A wrong or expired code is `404`. More than 10 wrong codes a minute from one address is `429`.

The client stores the token (an app: in the Keychain) and the hub's URL and id.

## 13.4 Managing clients

| Request | Scope | Op | |
|---|---|---|---|
| `GET /v1/me` | any | | → this client. |
| `DELETE /v1/me` | any | | The client revokes **itself**: what an app does when it is unpaired. → the client, with `revoked`. Its token stops working at once; it stays listed, and its records stay. |
| `GET /v1/clients` | `admin` | `client_list` | → `{ "clients": [Client] }`, each with `records` (live records it made). A revoked client stays listed, with `revoked` (the time), so its records keep a name. |
| `PATCH /v1/clients/{id}` | `admin` | `client_update` | `{ name?, scopes?, kinds? }` → the client. |
| `DELETE /v1/clients/{id}` | `admin` | `client_revoke` | The token stops working at once. Its records stay. |

`lastSeen` is written at most every 30 s.

**What is open when a client's rights change.** A request the hub holds for a client (`GET /v1/changes?wait=`,
`GET /v1/worker/jobs?wait=`) and an event stream do not outlive what the client may do:

- **Revoked** (by an admin, an op, or itself): each held request answers `401` at once, and its event streams end.
  An app learns that it was unpaired when it happens, not when its wait runs out.
- **Scopes or kinds changed** (`PATCH`): its event streams end, and a client that connects again reads under the new
  ones. A held request goes on under the new rights: it answers `403` at once when the scope it needs is gone, and
  it no longer answers a kind that was taken away. A rename ends nothing.

## 13.5 Every route

| Route | Scope | Spec |
|---|---|---|
| `GET /v1` | none | §13.1 |
| `POST /v1/pair` | none | §13.3 |
| `POST /v1/pairings` | `admin`, or `write` (delegated) | §13.3 |
| `GET`, `DELETE /v1/me` | any | §13.4 |
| `GET /v1/clients`, `PATCH`, `DELETE /v1/clients/{id}` | `admin` | §13.4 |
| `GET /v1/records`, `GET /v1/records/{id}` | `read` | [12 §12.6](12-records.md) |
| `PUT`, `DELETE /v1/records/{id}`, `POST /v1/records/batch` | `write` | [12 §12.4](12-records.md) |
| `GET /v1/changes` | `read` | [12 §12.6](12-records.md) |
| `GET /v1/kinds` | `read` | [12 §12.6](12-records.md) |
| `POST /v1/blobs/check`, `PUT /v1/blobs/{hash}` | `write` | [12 §12.5](12-records.md) |
| `GET`, `HEAD /v1/blobs/{hash}` | `read`, or `worker` | [12 §12.5](12-records.md) |
| `POST /v1/search`, `POST /v1/embed` | `search` | [12 §12.8](12-records.md) |
| `GET /v1/vectors` | `read` | [12 §12.8](12-records.md) |
| `GET /v1/events` | `read` | [12 §12.9](12-records.md) |
| `GET /v1/worker/jobs`, `POST /v1/worker/jobs/{id}`, `POST /v1/worker/heartbeat` | `worker` | [12 §12.7](12-records.md) |
| `GET /v1/worker`, `POST /v1/worker/retry` | `admin` | [12 §12.7](12-records.md) |

## 13.6 Writing a client

**A script that logs.** Make a code that can only write its own kinds, redeem it once, keep the token:

```sh
fr records pair --name "Studio thermometer" --kind service --scopes write --kinds 'sensor.*'
# on the machine of the script, once:
curl -s -X POST "$HUB/v1/pair" -H 'Content-Type: application/json' \
  -d '{"code":"7VJK-32PX","name":"Studio thermometer"}'          # → { "token": "fxh_…", … }
# every minute:
NOW=$(date +%s)
curl -s -X PUT "$HUB/v1/records/temp:studio:$NOW" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"kind\":\"sensor.temperature\",\"time\":$NOW,\"created\":$NOW,\"updated\":$NOW,\"data\":{\"celsius\":21.5,\"where\":\"studio\"}}"
```

The id is computed from the reading's time, so a retry replaces the same record. `$HUB` is the `hub` line of the
pairing output.

**An app that keeps a copy.**

1. Browse for `_fractonica-hub._tcp`, or scan the pairing link. Call `GET /v1`.
2. Redeem the code with the install's `device` id. Store the token, the URL and `hub.id`.
3. Read `GET /v1/changes?after=0` until `more` is false; store each record, and the last `cursor` with its `epoch`.
4. Send local changes with `PUT` or a batch, blobs first (`POST /v1/blobs/check`, then `PUT /v1/blobs/{hash}` for the
   missing ones). On `409`, adopt `details.current`. On `422`, upload `details.missing` and send again. Keep a sent
   record marked as waiting until the feed has carried it; one the feed, read to its end after the answer, did not
   carry is sent again ([12 §12.6](12-records.md)). The cursor reaching the answered `rev` proves nothing.
5. Stay current: hold `GET /v1/changes?after=<cursor>&epoch=<epoch>&wait=25` open, or listen to `GET /v1/events`.
6. On `410 gone` the hub's store is not the one the cursor came from (it was put back from a copy): forget the
   cursor, read from 0, and send your own records again.
7. On `401` the client was revoked: stop, and offer to pair again. A held request answers it at once.
8. When `GET /v1` shows another `hub.id` at the stored address, it is another hub: pair again and read from 0.
9. To unpair, `DELETE /v1/me`, then forget the token.

An implementation of the record itself (its canonical JSON, its hash, who wins a tie) checks itself against
`schema/vectors/records.json` ([12 §12.4](12-records.md)).

**An embedding worker.** Pair with `--kind worker --scopes worker`, then loop on `GET /v1/worker/jobs?wait=25`, embed,
and `POST` each result ([12 §12.7](12-records.md)). The worker written for the journal hub (`fractonica/clock`,
`hub/worker/`) works unchanged once it is given this hub's URL and a token.

**An agent on the hub's machine** needs none of this: it uses the ops (`fr records …`, or the same names over
`fr mcp`).

## 13.7 Security

The client port is for a LAN lab, like the rest of the hub. What it does and does not do:

- **It signs clients in.** A request without a working token gets nothing but `GET /v1` and the chance to redeem a
  code. A token carries its own scopes and kinds, and can be revoked.
- **It does not encrypt.** Tokens, records and files cross the network as plain HTTP. Anyone who can read the
  network's traffic can read them and take a token. Do not expose the port to the internet, and do not use it on a
  network you do not trust.
- **It does not prove which hub answers.** A client trusts the address it was given.
- `GET /v1` tells anyone on the network the hub's name, its ids and its ports.
- The other ports are unchanged: node links and OTA images are served without authentication, and the control API
  is loopback only ([08 §8.10](08-hub.md)).

A TLS port with a pinned key is designed (design unify-u1 D14) and not built. The pairing link leaves room for it.

## 13.8 What is not built

Stage 1 of design unify-u1 is records and this port. Still to come, each in its own stage:

- **Device control for clients**: a `devices` scope and `POST /v1/op/<name>`, so an app drives boards through a hub
  as the dashboard does (stage 3). Today a client reaches records only.
- **`FractonicaLink`**, the Swift package that makes an app a client, a device, or a hub (stages 2, 3 and 5).
- **A records page in the dashboard**, **recorders** that turn device events into records, and **records between
  the hubs of a network** (stage 4). Today the port serves no web page, and a store belongs to one hub.
