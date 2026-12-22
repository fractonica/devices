# 13 — The client port

Port **7424** is where apps, scripts and workers on the network reach a hub: its records ([12](12-records.md)) and,
since stage 3 of design unify-u1, its fleet (§13.9). It is the hub's fourth LAN port and the only one that signs its
callers in: every client holds its own token, with its own rights. The control API on 7420 stays on loopback and stays
as it is.

A **client** here is a program, not a board. A board is a *device* and speaks the node protocol on 7421
([05](05-network.md)). An app can be both: §13.10.

Code: `packages/hub/src/records/server.ts` (the port), `store.ts` (clients, pairing), `fleet.ts` (operations, the app
socket), `node.ts` (a client as a device), `index.ts` (start, the advert).

## 13.1 The port

| | |
|---|---|
| Port | 7424/tcp (`--client-port`). A test hub (node port not 7421) takes any free port. |
| Bind | `0.0.0.0` (`--node-host`, as the node ports) |
| Protocol | plain HTTP/1.1 (`node:http`), every route under `/v1`, and one WebSocket, `/v1/app` (§13.9). Any other path is `404`: no dashboard, no SDK, nothing of `/api/v1`. |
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
  | 409 | `conflict` | the hub holds a newer version (`details.current`); a device id or an alias that is taken (§13.10) |
  | 410 | `gone` | a feed cursor that is not from this store's history: read again from 0 ([12 §12.6](12-records.md)) |
  | 413 | `too_large` | a body over its limit |
  | 422 | `unprocessable` | a record that names missing blobs; bytes that are not their hash |
  | 429 | `rate_limited` | too many wrong pairing codes |
  | 503 | `unavailable` | no worker, no address to give a device, or the hub is stopping; carries `Retry-After` |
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
  boards connect to. These are the facts a board's HELLO exchange carries; none is a secret. An app that joins as a
  device is told where to connect in its enrolment (§13.10). One that lends the fleet a camera or a microphone takes
  `node_http_port` from here: its streams go there (§13.10).

**Discovery.** On macOS the hub registers the port with Bonjour as `_fractonica-hub._tcp`, with TXT `path=/v1`,
`hub=<the hub's id>` and `name=<its name>`, next to the nodes' own `_fractonica._tcp` ([08 §8.10](08-hub.md)). An app
browses for it and then calls `GET /v1`. `hub_status.records.advert` has its state, and a lost advert is a warning.
A hub that runs with `--no-advert`, and a test hub, registers none: such a hub is given to the app by address (the
pairing link carries it).

## 13.2 Clients, scopes and kinds

A client is `{ id, name, kind, platform, scopes, kinds, created, lastSeen, node? }`. `node` is the device it is in the
fleet, `{ device_id, alias, addr }`, and absent when it is none (§13.10).

- `kind`: `device` (an app on a phone or a computer), `service` (a script, a logger, an MCP server), `worker` (the
  embedding worker), `browser` (a web page).
- `scopes`, any of:

  | Scope | Allows |
  |---|---|
  | `read` | list and get records, the change feed, blobs, vectors, the event stream |
  | `write` | create, replace and delete records; upload blobs |
  | `search` | `POST /v1/search`, `POST /v1/embed` |
  | `worker` | take embedding jobs and return vectors |
  | `admin` | manage clients and pairing codes; write any record; with `devices`, the ops that cannot be undone |
  | `devices` | see the fleet and drive it: operations and the app socket (§13.9) |
  | `node` | be a device of the fleet (§13.10) |

- `kinds`: globs that limit `read` and `write` to record kinds, default `["*"]`. `"journal.*"` matches
  `journal.entry`. A write of a kind outside them is `403`; reads leave such records out without saying so. They say
  nothing about devices.

`c_local` is the hub itself: kind `service`, every scope, no token. The ops write as it, so a record made with
`fr records put` has `source: "c_local"`. It can be renamed and cannot be revoked.

The hub keeps only the SHA-256 of a token. A token is shown once, to the client that redeems a pairing code; no op,
list or log carries one.

## 13.3 Pairing

Pairing turns a short one-time code into a long-lived token.

**1. Make a code** on the hub:

```sh
fr records pair --name "Phone"
# code 7VJK-32PX (good for 10 min)
#   hub  http://192.0.2.10:7424
#   link fractonica://pair?hub=http%3A%2F%2F192.0.2.10%3A7424&code=7VJK-32PX
```

The op is `pairing_make` ([12 §12.11](12-records.md)). Defaults: scopes `read`, `write`, `search`,
`devices`, `node` (a paired app is its owner's own unless told otherwise); kinds `*`; 10 minutes (30 s to 30 days).
Give a script or a logger only what it needs: `--scopes write`. `--kind` is the default kind of the client that redeems
it. The `link` carries the hub's LAN address so a phone can reach it, and is what a QR code holds; `--hub-url` puts
another base URL in it, for a hub reached another way. A client must ignore query parameters of the link it does not
know.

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
{ "client": { "id": "c_01K8…", "name": "Phone", "kind": "device", "scopes": ["read", "write", "search", "devices", "node"], "kinds": ["*"] },
  "token": "fxh_…",
  "hub": { "id": "h_01K8…", "name": "lab", "version": "0.1.0" } }
```

With a `node` block in the body the client becomes a device in the same step: §13.10.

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
| `PUT /v1/me/node` | `node` | | The client becomes a device: §13.10. |
| `DELETE /v1/me/node` | any | | It is a device no more. → the client. |
| `GET /v1/clients` | `admin` | `client_list` | → `{ "clients": [Client] }`, each with `records` (live records it made). A revoked client stays listed, with `revoked` (the time), so its records keep a name. |
| `PATCH /v1/clients/{id}` | `admin` | `client_update` | `{ name?, scopes?, kinds? }` → the client. |
| `DELETE /v1/clients/{id}` | `admin` | `client_revoke` | The token stops working at once. Its records stay. |

`lastSeen` is written at most every 30 s. A client paired before stage 3 keeps the scopes it has: `fr records client set
<id> --scopes …` gives it the new ones, and the app sees them in `GET /v1/me`.

**What is open when a client's rights change.** A request the hub holds for a client (`GET /v1/changes?wait=`,
`GET /v1/worker/jobs?wait=`) and an event stream do not outlive what the client may do:

- **Revoked** (by an admin, an op, or itself): each held request answers `401` at once, and its event streams end.
  An app learns that it was unpaired when it happens, not when its wait runs out.
- **Scopes or kinds changed** (`PATCH`, or the same `device` pairing again with a code of other ones): its event
  streams end, and a client that connects again reads under the new ones. A held request goes on under the new rights: it answers `403` at once when the scope it needs is gone, and
  it no longer answers a kind that was taken away. A rename ends nothing.

Its **app socket** closes in both cases: with `4401` when the client was revoked (do not come back), with `1001` when
its scopes or kinds changed (connect again, under the new ones). Its **device** leaves the fleet when the client is
revoked or loses `node` (§13.10).

## 13.5 Every route

| Route | Scope | Spec |
|---|---|---|
| `GET /v1` | none | §13.1 |
| `POST /v1/pair` | none | §13.3 |
| `POST /v1/pairings` | `admin`, or `write` (delegated) | §13.3 |
| `GET`, `DELETE /v1/me` | any | §13.4 |
| `PUT /v1/me/node` | `node` | §13.10 |
| `DELETE /v1/me/node` | any | §13.10 |
| `POST /v1/op/{name}` | `devices`, for some ops also `admin` | §13.9 |
| `GET /v1/app` (WebSocket) | `devices` | §13.9 |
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
- **It keeps the hub's machine out of reach.** Whatever a client's scopes, no op that reads or writes a path on the
  hub's disk, opens a USB port, builds, flashes, or touches the Wi-Fi network answers on this port (§13.9).
- **It lets a client with `devices` drive every board**, and one with `admin` as well update their firmware over the
  air with a build the hub has.
- **It does not encrypt.** Tokens, records and files cross the network as plain HTTP. Anyone who can read the
  network's traffic can read them and take a token. Do not expose the port to the internet, and do not use it on a
  network you do not trust.
- **It does not prove which hub answers.** A client trusts the address it was given.
- `GET /v1` tells anyone on the network the hub's name, its ids and its ports.
- The other ports are unchanged: node links and OTA images are served without authentication, and the control API
  is loopback only ([08 §8.10](08-hub.md)). An app that is a device connects to the node port as a board does, with no
  credential: its enrolment is signed in, its node link is not.

A TLS port with a pinned key is designed (design unify-u1 D14) and not built. The pairing link leaves room for it.

## 13.8 What is not built

Stages 1 and 3 of design unify-u1 are records, the fleet and this port; stage 2 is the Swift client of records. Still
to come:

- **Live streams for clients** (camera, audio, CSI: `/app/stream`), and a board's files and pictures: an op that writes
  a file on the hub is closed here. They come as records with files (stage 4).
- **A phone that is a hub** (stages 5 and 6).
- **A records page in the dashboard**, **recorders** that turn device events into records, and **records between
  the hubs of a network** (stage 4). Today the port serves no web page, and a store belongs to one hub.

## 13.9 The fleet

A client with the scope `devices` sees the boards and drives them, through the same ops the CLI and the dashboard use
and through the same socket an app of the SDK uses.

### Operations: `POST /v1/op/{name}`

The body is the op's input, the answer its Result envelope ([09 §9.2](09-agent-api.md)): `{ ok, data?, error?, cursor }`.

```sh
curl -s -X POST "$HUB/v1/op/command_send" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"selector":"lamp","command":"status.set","args":{"on":true}}'
# → { "ok": true, "data": { "results": [ { "alias": "lamp", "status": "ok", … } ] }, "cursor": "c:…" }
```

- **An answer of the op is `200`, a refusal included**: `{ "ok": false, "error": { "code": "DEVICE_OFFLINE", … } }`. The
  port's own errors (§13.1) are for what never reached the op: `401`, `403` for an op or a command this client may not
  use, `404` for a name that is no op.
- It runs through the hub's one dispatch point. A board another hub of the network holds is reached through this one;
  `X-Fr-At: <hub name>` asks a named hub; `at` in the answer says which hub ran it.
- A wait (`wait_for_event`, `job_wait`, …) ends when the request does.
- `op.called` carries `client: "app"` and `client_id`, so the events say which client did it.

**Who may call what.** Each op of the registry says who on the LAN may call it, and one that says nothing is closed:

| `lan` of the op | Needs |
|---|---|
| `devices` | the scope `devices`: reading the fleet, and what a board can undo |
| `admin` | `devices` and `admin`: what cannot be put back, or changes what a board runs |
| none | closed, whatever the scopes: it names a path on the hub's disk, uses a USB port or the build tools, changes the network, or has its own route under `/v1` (the record and client ops) |

The whole table is generated: **[13a](13a-lan-ops.md)**. Three rules go with it:

- **Commands.** `command_send`, `binding_set` and the app socket carry any command of the catalog, so the commands have
  a table too (13a): `fr.storage` `remove` needs `admin` as `storage_rm` does, and what only the hub tells a node
  (`fr.node` `net_set`, `reboot`, a stream's start) is closed. The check covers every device the selector could name.
- **Topics.** A MSG topic that begins with `fr.` is the hub's own and closed.
- **Jobs.** `job_get`, `job_wait`, `job_logs` and `job_cancel` reach the jobs this client's calls started; with `admin`,
  every job. `Job.client` names the client.

### Live state: `GET /v1/app`

A WebSocket that speaks `fr-app/1`, the protocol of `@fractonica/sdk` ([07 §7.9](07-capabilities-sdk.md)): the hello, the
welcome with every board, its instances and its values, events and state as they happen, and `cmd` and `msg` frames. Three
things differ from `/app` on the hub's own machine:

- The hello's `token` is the client's token. A token that does not work, or one without `devices`, closes the socket
  with `4401`. The token never goes into the URL.
- The welcome says what this client may send, already narrowed to its scopes:
  `"may": { "commands": { "fr.led": ["set", "toggle", "blink", "stop"], … } }`. An app that draws a board's controls from
  the catalog shows only these. A capability that is not there, or a command that is not in its list, is closed. A change
  of the client's scopes ends the socket (below), so the list is always the current one. More fields may come beside
  `commands`.
- A frame the client may not send (the rules above) is answered with `{ "t": "result", "ok": false, "status":
  "forbidden", "error": "…" }`, also a `cmd` with `ack: "none"`.

`4401` means the client was revoked or never had the right: do not connect again. `1001` means the hub is stopping or
the client's rights changed: connect again.

`/app/stream` (camera, audio, CSI) has no counterpart here.

## 13.10 A client as a device

An app that runs the node runtime (`firmware/components/fr_embed`, [03 §3.10](03-firmware.md)) is a device of the fleet:
it has an address and an alias, it is online while it is connected, it has instances, and a board can be bound to it. It
needs what a flash gives a board. It gets that from the hub it is paired with, in the pairing itself or later. Both need
the scope `node`.

**With the code.** `POST /v1/pair` takes a `node` block:

```json
{ "code": "7vjk32px", "name": "Studio Phone", "device": "6F1C0E2A-…",
  "node": { "device_id": "02a0b1c2d3e4", "board": "apple-iphone", "profile": "fractonica" } }
```

- `device_id`: 12 hex digits the app makes at random once and keeps (an app on a phone: in the Keychain). It must be
  **locally administered**: the second digit is `2`, `6`, `a` or `e`. A factory MAC, which is a board's id, never is.
- `board` says what it runs on, `profile` which app it is: 1 to 48 of `a-z 0-9 . _ -`.
- `alias` is optional: the name of a device new to the fleet. Without it the client's name becomes one (`studio-phone`,
  then `studio-phone-2`). A device the fleet knows keeps its alias, which the owner may have changed.

The answer has the pairing's fields (§13.3), and:

```json
{ "node": { "device_id": "02a0b1c2d3e4", "alias": "studio-phone", "alias_rev": 1, "addr": 31, "net": 41235,
            "epoch_floor": 1, "host": "lab.local", "ip": "192.0.2.10", "port": 7421 } }
```

This is what a flash writes into a board's identity ([06 §6.3](06-identity-ota.md)) and where the hub's node port is:
connect to `host`, or to `ip` where names do not resolve. Start the node with a boot epoch of at least `epoch_floor`,
and count it up at every start.

**The pairing never fails because of the device.** The client has its token whatever came of it. When it could not be
made a device the answer is `201` with `"node": null` and `"node_error": { code, message, details? }`. A malformed block
is `400` before the code is used, so the code still works.

**Later, or again: `PUT /v1/me/node`** with the block as the body → the `node` object. An app calls it when it got the
scope after it was paired, after a `node_error`, and at every start (the same block answers the same device, with the
alias and the address it has now). `404` on a hub from before stage 3.

| Refusal | When |
|---|---|
| `403 forbidden` | the client lacks `node` |
| `409 conflict` | the id is another client's device, or a device of the fleet that is no app; or the alias asked for is taken (`details.alias`) |
| `503 unavailable` | the hub has no network stored, so it has no addresses; or it is a member of a network and the hub that hands out addresses (the registrar) does not answer |

**One device a client.** Another `device_id` takes the place of the one before.

**In the registry** the row has the tag `app`, no chip, and names its client: `device_get` answers `client: { id, name,
last_seen }`, and `fr records clients` shows the device in its column. Every hub of the network has the row. The same app
paired with a second hub of the network is the same device there; the row stays with the client that enrolled it.

**It ends** when the client is revoked or unpairs itself, when it loses the scope `node`, or with `DELETE /v1/me/node`:
its session ends at once and the row stays, not provisioned, with its address, which no other device gets. Pairing again
with the same `device_id` brings the same address and alias back. The hub takes nothing more of a stream that runs then
(a viewer hears `net_lost`, a recording keeps what came), and it does not answer the node's HELLOs until the app is
paired again (`unpaired_hello` of the router's counters in `hub_status`).

**Its cameras and microphone** (since phone-p1). An app may have instances of `fr.camera` 1.1 and `fr.audio_in` 1.2
beside its battery ([`fr_embed`](../../firmware/components/fr_embed/README.md)). The hub starts and stops them as a
board's, and they send to `network.node_http_port` of `GET /v1` as a board does: a POST for each stream, on the network
the owner trusts, not encrypted.
- The property `access` says whether the instrument may be started: `open`, `off` (switched off in the app; a start is
  `CAPABILITY_UNSUPPORTED`) or `taken` (the app uses it itself; `DEVICE_BUSY`).
- A stream the app takes its camera from ends `interrupted`, one its owner stops there ends `stopped`. A viewer that
  asked `keep` gets the first one back and not the second ([08 §8.13](08-hub.md)).
- **The app's switch is what allows it.** A stream needs no question at each start, so an app starts with cameras and
  microphone off and shows on its screen what is live.

**Nothing is flashed to an app.** `flash_start`, `ota_deploy` and `deploy` refuse one: "an app updates through its
store". A selector such as `all` leaves it out, and the answer's `left_out` says so.
