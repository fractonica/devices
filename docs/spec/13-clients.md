# 13 — The client port

Port **7424** is where apps, scripts and workers on the network reach a hub: its records ([12](12-records.md)) and,
since stage 3 of design unify-u1, its fleet (§13.9). It is the hub's fourth LAN port and the only one that signs its
callers in: every client holds its own token, with its own rights. The control API on 7420 stays on loopback and stays
as it is.

A **client** here is a program, not a board. A board is a *device* and speaks the node protocol on 7421
([05](05-network.md)). An app can be both: §13.10. So can a page in a browser: §13.11.

Code: `packages/hub/src/records/server.ts` (the port), `store.ts` (clients, pairing), `fleet.ts` (operations, the app
socket), `node.ts` (a client as a device), `web-node.ts` (a browser as one), `page.ts` (its page), `index.ts` (start, the
advert).

## 13.1 The port

| | |
|---|---|
| Port | 7424/tcp (`--client-port`). A test hub (node port not 7421) takes any free port. |
| The same over `https` | 7425/tcp (`--client-tls-port`, 0 beside a client port of 0: any free one), every route and socket of this chapter, with a certificate the hub makes (§13.12). 7424 stays plain, and stays. |
| Bind | `0.0.0.0` (`--node-host`, as the node ports) |
| Protocol | HTTP/1.1 (`node:http`), every route under `/v1`, and WebSockets: `/v1/app` and `/v1/stream` (§13.9), `/v1/node` and `/v1/node/stream/{id}` (§13.11). The one page here is `/device`, which makes a browser a device (§13.11). Any other path is `404`: no dashboard, no SDK, nothing of `/api/v1`. |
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
  "network": { "hub": "5d1c20a0b1c2", "name": "lab", "net_id": 41235, "node_port": 7421, "node_http_port": 7422 },
  "https": { "port": 7425, "names": ["lab.local", "192.0.2.10"], "fingerprint": "AC:C4:ED:…" }
}
```

- `hub.id` is the **record store's** identity. An import of the journal hub's data keeps that hub's id
  ([12 §12.10](12-records.md)), so an app recognises its hub at the new address.
- `embedding.model` is the model of the stored vectors (`google/embeddinggemma-2` until a worker has reported one).
- `https`: where the same port speaks `https`, the names its certificate is good for and the SHA-256 of its root (§13.12); `null`
  when it does not.
  Absent from an older hub.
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

A client is `{ id, name, kind, platform, scopes, kinds, created, lastSeen, paired?, node? }`. `paired` is when it last
redeemed a code (one that pairs again keeps its `created`), absent for a client from before that was kept. `node` is the
device it is in the fleet, `{ device_id, alias, addr }`, and absent when it is none (§13.10).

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
  | `devices` | see the fleet, watch its cameras and microphones, and drive it: operations and the two sockets (§13.9) |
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

**PAIR** on the dashboard's DEVICES page makes the same code with one press and shows the same QR code, the code and the
address to type. While it is open it asks `client_list` who has `paired` since, names that client and takes the code off
the screen. Closing it does not take a code back: one nobody used runs out by itself.

**For a browser** (`--kind browser`, or PAIR › A BROWSER) the default scope is `node` alone, and the answer also has `page`: the
address that opens the device page and pairs it, `http://<hub>.local:7424/device#code=7VJK-32PX&name=Kitchen`. The QR code
is that address, for the device's own camera. `page_addr` is the same by number, for a device that does not know `.local`
names. The code is in the fragment (after `#`), which a browser never sends to a server; the page takes it out of its
address as soon as it has read it. §13.11.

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

**Go on from another address.** A browser keeps what a page remembers apart for each address, so a page paired at
`http://…:7424` knows nothing at `https://…:7425`. **`POST /v1/me/move`** with the client's token → `{ code, expires }`: a
code for this same client, good once and for 10 minutes; asking again ends the one before. `POST /v1/pair` with it answers
the same client (its id, name, scopes, kinds and device stay, whatever the body says) and a new token. The old token is
refused from then on, and its sockets close with `4401`. The device page carries it in its link, `…/device#code=…&id=<its
device id>`, and is then the device it was.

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

Its **app and stream sockets** close in both cases: with `4401` when the client was revoked (do not come back), with
`1001` when its scopes or kinds changed (connect again, under the new ones). Its **device** leaves the fleet when the client is
revoked or loses `node` (§13.10).

## 13.5 Every route

| Route | Scope | Spec |
|---|---|---|
| `GET /v1` | none | §13.1 |
| `POST /v1/pair` | none | §13.3 |
| `POST /v1/pairings` | `admin`, or `write` (delegated) | §13.3 |
| `GET`, `DELETE /v1/me` | any | §13.4 |
| `POST /v1/me/move` | any | §13.3 |
| `PUT /v1/me/node` | `node` | §13.10 |
| `DELETE /v1/me/node` | any | §13.10 |
| `POST /v1/op/{name}` | `devices`, for some ops also `admin` | §13.9 |
| `GET /v1/app` (WebSocket) | `devices` | §13.9 |
| `GET /v1/stream` (WebSocket) | `devices`; with `node` alone, only what the client's own screen shows | §13.9, §13.11 |
| `GET /v1/node`, `GET /v1/node/stream/{id}` (WebSockets) | `node`, and it is a device | §13.11 |
| `GET /v1/node/shown/{show_id}`, `GET /v1/node/audio/{play_id}` | the same | §13.11 |
| `GET`, `HEAD /v1/node/shown/{show_id}/{ticket}` | none: the ticket | §13.11 |
| `POST /v1/me/screen` | `node` | §13.13: a key for the page as an app's screen |
| `GET /v1/node/widget/{n}`, `PUT …/answers`, `POST …/check`, `…/files`, `…/end`, `…/say` | the same | §13.14 |
| `GET`, `HEAD /v1/node/widget/{n}/shown/{file}/{ticket}` | none: the ticket | §13.14 |
| `GET`, `HEAD /device`, `/device/{file}` | none | §13.11 |
| `GET`, `HEAD /device/hub.crt` | none | §13.12 |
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
- **It lets a client with `devices` drive every board, and see and hear every one that has a camera or a microphone**,
  a phone that lends its own among them (its switches are its owner's consent); and one with `admin` as well update their firmware over the
  air with a build the hub has.
- **7424 does not encrypt.** Tokens, records and files cross the network as plain HTTP. Anyone who can read the
  network's traffic can read them and take a token. Do not expose the port to the internet, and do not use it on a
  network you do not trust.
- **7424 does not prove which hub answers.** A client trusts the address it was given.
- **7425 encrypts, and proves the hub to a device that installed its root** (§13.12). A browser that only went on past its
  warning has the first and not the second. How a device gets the root is itself plain HTTP: somebody on the network who
  changes traffic could hand it another. Compare the fingerprint the system shows with `fr records cert` where that matters;
  `fr records cert --trust` does so itself, and takes nothing from the network. Today only the
  device page uses 7425; apps, scripts and workers go on over 7424.
- `GET /v1` tells anyone on the network the hub's name, its ids and its ports.
- **`/device` is served to anyone**, and holds nothing of the hub: without a code the page can only ask for one. A browser
  paired there gets the scope `node`: it is a screen, a button and a speaker, a camera and a microphone where the person
  switches them on, and can read no record and see no other device, except the one its own screen was told to show, for as
  long as it shows it. Its pictures and sound go up over `https`; who watches them over 7424 gets them unencrypted.
- The other ports are unchanged: node links and OTA images are served without authentication, and the control API
  is loopback only ([08 §8.10](08-hub.md)). An app that is a device connects to the node port as a board does, with no
  credential: its enrolment is signed in, its node link is not.

An app that trusts the hub by a pinned key (design unify-u1 D14) is not built. The pairing link leaves room for it, and
7425 is there to speak to.

## 13.8 What is not built

Stages 1 and 3 of design unify-u1 are records, the fleet and this port; stage 2 is the Swift client of records. Still
to come:

- **Pages that talk back, and a keyboard as an instrument** (design web-device-w1 stage C), and asking somebody
  something on a screen (design [ask-a1](../design/ask-a1.md)).
- **Wi-Fi sensing for clients**: `/v1/stream` gives cameras and microphones, no CSI.
- **A board's own files** (its card, a WAV or a picture written to the hub's disk): an op that writes a file on the hub is
  closed here. What a client wants to keep it takes as an entry with a file (`capture_take`).
- **A phone that is a hub** (stages 5 and 6).
- **Records between the hubs of a network** (stage 4). Today a store belongs to one hub.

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
- **Jobs.** `job_get`, `job_wait`, `job_logs`, `job_cancel` and `job_finish` reach the jobs this client's calls started;
  with `admin`, every job. `Job.client` names the client.
- **What it takes is its own.** `capture_take` ([14 §14.4](14-flows.md)) writes its entry as the client that asked, so the
  client may change and delete it. It needs `write` and the kind `feed.<type>` as any write does, and is refused before
  anything is taken. It runs on this hub only (`X-Fr-At` is refused: the client has no records at another); the board may
  be anywhere in the network.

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

### Cameras and microphones: `GET /v1/stream`

A WebSocket for one camera or one microphone, live (design watch-w1). It speaks `/app/stream`'s protocol word for word
([08 §8.13](08-hub.md)): the client's first frame is `stream.hello`, the hub answers `stream.welcome`, then each picture
is a binary message with one `mjpg1` block and each piece of sound one with a `pcm1` block. What differs:

- `token` in the hello is the client's token, never in the URL.
- The instance must be a camera (`fr.camera`) or a microphone (`fr.audio_in`). Anything else is closed with `4403`: a
  sensor too, since where a phone is, is not a client's to ask for. Its commands are not in [13a](13a-lan-ops.md) either.
- Any number of clients share the stream that runs, with its size and rate; the board sends it once.
- A slow client loses pictures, never the others: the hub drops for it and says how many (`stream.gap`).

| Closed with | Means |
|---|---|
| `4400` | the hello is wrong, or no such device or instance |
| `4401` | the token does not work, or the client was revoked. Do not come back |
| `4403` | this client may not have this stream: no scope `devices` (a browser that is a device: its screen was not told to show it), or not a camera or a microphone. Do not come back |
| `1000` | a browser that is a device: its screen shows something else now |
| `4409`, `4429` | as on `/app/stream` |
| `1001` | the hub is stopping, or the client's rights changed. Connect again |

```json
{ "t": "stream.hello", "v": 1, "token": "fxh_…", "device": "cam-esp32-2", "instance": "cam", "start": {}, "keep": true }
```

`keep` is what an app that shows a picture wants: the stream comes back by itself after lost Wi-Fi, a restarted board or
a switch turned on again, and `stream.waiting` says meanwhile why there is none.

*Known limit:* the capability of a board at another hub of the network is known here only once that hub has answered. A
stream that turns out to be neither camera nor microphone is closed then, before anything of it is passed on.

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

**Its sensors and buttons** (since phone-p1 stage B). An app may also have `fr.sensor` and `fr.button`. They have the
same `access` and the same switch in the app. A sensor whose trait `quiet` is true (its place) sends nothing until
somebody at the hub reads it or streams it, and the hub keeps none of what it says but a recording that was asked for.

**Its flashlight and its vibration** (since phone-p1 stage B). An app may also have `fr.led` 1.1 (`torch`) and `fr.haptic` 1.2
(`haptic`), driven as a board's: `command_send`, bindings, flows, a paired client. Their trait `lent` is true, and they have the
same `access` and a switch in the app ([07](07-capabilities-sdk.md)). A command the switch refuses has the status `unsupported` or
`busy`, `error` in words and `access` in `details`. The light goes out and the vibration ends when the person presses STOP, when
the app leaves the screen, and 10 s after the hub fell silent.

**Its screen** (since screen-s1). An app may also have `fr.display` 1.5 (`screen`), one at most, with the traits `page` and `lent`: it takes
`show` and `set_brightness` and none of the drawing commands. It has the same `access` and a switch in the app, and refuses in the same
words. What it shows, the hub's page draws (§13.13).

**Nothing is flashed to an app.** `flash_start`, `ota_deploy` and `deploy` refuse one: "an app updates through its
store". A selector such as `all` leaves it out, and the answer's `left_out` says so.

## 13.11 A browser as a device

A page in a browser can be a device of the fleet (design [web-device-w1](../design/web-device-w1.md)): an old tablet on the
wall, a laptop, a phone. It is a client of §13.10 that cannot open the node port, so the same traffic comes over this one.
To the rest of the hub it is a device like a board: presence, commands, events, flows, bindings' events, the other hubs.

Two parts, both in this repository:

- **`@fractonica/node`** (`packages/node`): a device in TypeScript, for a browser or Node.js. It uses only what both have
  (`WebSocket`, `fetch`, `crypto.getRandomValues`), and everything else is given to it.
- **The device page** (`packages/device-page`, built with Vite, served at `/device`): that library with a screen, a button, a
  touch panel and a speaker. `fr doctor --fix` builds it with the dashboard.

```ts
import { button, createNode, screen } from '@fractonica/node';

const node = createNode({
  hub: 'http://lab.local:7424',
  name: 'Desk',
  storage: localStorage,                     // where its token and its id are kept
  instruments: { button: button() },         // by name, in port order: keep both between versions
});
await node.pair('7VJK-32PX');                // once: the code, or the whole link
node.start();                                // from then on it comes back by itself
node.state;                                  // { is: 'online' }
```

`hub` may also be a function that gives **several addresses of the one hub**, best first. It is asked at each try: an address where nothing
answers within 4 s is left for the next, and the one that answered is kept to; everything else the library asks of the hub goes there
too. Only addresses that prove to be the hub belong in it, since each is given the token. `node.hub` is the one in use.

An instrument is `{ cap, traits, properties(), attach(port), <command>(args) … }` in the catalog's names and JSON shapes, so one of
your own for any capability takes a few lines (`packages/node/src/instrument.ts`). There are `button`, `touch`, `screen`,
`speaker`, `camera` and `microphone`. A command that will not do it throws `new Refused('busy')`; the statuses are the RESULT's.

### The hub link: `GET /v1/node`

A WebSocket. The first frame is JSON text, within 5 s:

```json
{ "t": "node.hello", "v": 1, "token": "fxh_…" }
```

→ `{ "t": "node.welcome", "v": 1, "device": "02a0b1c2d3e4" }`. From then on each **binary** message is one envelope of the
node protocol ([05](05-network.md)), both ways, exactly as in the node port's TCP stream without its length prefix: HELLO,
WELCOME, heartbeats, commands and their RESULTs, events, state. There is no UDP and none is missed. Differences from a board:

- Only the client's own device may say HELLO here. A HELLO for another id is dropped and counted.
- **One link a device.** The same device opened a second time takes over; the first socket closes with `4409`, and does not come back
  by itself.
- Bindings *to* it are refused (`UNSUPPORTED`): a board cannot reach it without the hub. A flow can, and a binding *from* a
  board's event to it is what a flow is for.
- The hub adds text frames. `node.values {show_id, online, values: [{name, measures, value, unit}]}` is what a view of
  another device's values shows now, at most 4 times a second and only when it changed. Unknown ones are ignored.

| Closed with | Means |
|---|---|
| `4400` | the hello is wrong, or did not come |
| `4401` | the token does not work, or the client was revoked. Pair again |
| `4403` | this client is no device |
| `4409` | the device was opened somewhere else, or the hub speaks another version |
| `1001` | the hub is stopping, or the client's rights changed. Connect again |

### Streams up: `GET /v1/node/stream/{stream_id}`

Where a board POSTs a stream to port 7422, a page opens a WebSocket: `{ "t": "node.stream", "v": 1, "token", "kind": "jpeg",
"format": "mjpg1" }` (or `audio` with `s16le;rate=16000;ch=1`), then one block a binary message in the boards' formats, and
`{ "t": "node.stream_end" }` at its end. The hub hands them to the route a board's go to and answers `node.stream_done
{status}`; `4404` is a stream it did not ask for. The library's `camera` and `microphone` use it.

### Its camera and microphone

`cam` is `fr.camera`, `mic` is `fr.audio_in`; a phone or a tablet has `back` and `front` in place of `cam`. The page has them only
where the browser gives them: over `https` (§13.12), or on the hub's own computer at `127.0.0.1`. At a plain address the
device has no such instruments, and the page's panel shows the way to the secure one.

- **They start off**, each with a switch in the page's panel, and the browser asks as well. The state is the property `access`:
  `open`; `off`, and the hub is refused with "switched off on the device"; `taken`, "in use on the device itself" (a phone runs
  one camera at a time, and none while the page is hidden). A capture waits for a taken one. The switches are kept.
- **The page says so while one runs**, on a line with STOP. STOP ends the stream with the reason `stopped`, which no kept view undoes.
- The microphone needs START, since the browser's audio runs from then on. It gives 8000 to 48000 samples a second, 16000
  unless asked otherwise. What the browser swallowed is silence in the recording, so that keeps its length.
- Pictures go as fast as the camera makes new ones, at most 30 a second, and slower when the network does not keep up. A
  computer's camera goes on while its page is hidden.

### The screen: `fr.display` `show`

A screen that is a page has the trait `page` (`fr.display` 1.4, [07 §7.8](07-capabilities-sdk.md)). The op **`screen_show`** (`fr screen`) puts
anything on it:

| `what` | |
|---|---|
| `text` | `value`: large, centred, as large as it fits; with `color` and `emoji` |
| `image`, `video`, `sound` | `file` of the hub's machine: PNG, JPEG, GIF, WebP, AVIF, SVG; MP4, WebM; WAV, MP3, M4A, OGG. What the browser itself cannot show is refused, and what was there stays |
| `view` | `value`: `<device>/<instance>` of any device of the network: a camera or a microphone live, else its values |
| `page` | `file` or `html`, a page of your own; or `value`, an address |
| `entry` | `value`: a record of **this** hub's store: its picture, film or sound, else its words |
| `clock` | the Fractonica clock, which is there when nothing else is. `value`: its face, `instrument` (the usual), `reading` or `earth-phase`; it keeps the last one |

- `for_s`: then the clock comes back. `0`: until the next. A sound that ends brings the clock back too.
- What it shows is state: `<screen>.showing` and `.shown`.
- **How it gets there.** A text, the clock and an address are in the command itself, so a paired app sends `show` with
  `command_send`; `screen_show` is closed to it, since it takes paths of the hub's disk. The rest the hub keeps for that
  screen under a new number (`show_id`), in `FR_HOME/screens`; the page asks `GET /v1/node/shown/{show_id}` what it is and,
  for a file, gets a path with a **ticket** in it, a secret of that file, because neither `<video>` nor an iframe can carry a token.
  Files answer ranges. One thing a screen is kept: the next `show` deletes the one before, and `404` says so.
- **It answers when the thing is up**, or why it is not: a browser says so with its RESULT, an app with the event `showed` (§13.13).
- It survives: the page loaded again and the hub restarted both show what was there, unless its time was over.
- **A view** is watched over `/v1/stream` like an app's, but this client may watch only what its screen shows.
- **Your own page** runs in a sandboxed frame without an origin: scripts run, but it cannot reach the device's token, its
  storage or the hub's API. An address is framed the same way; a site that forbids being framed stays empty.
- `clear`, `text`, `fill_rect`, `bitmap`, `ui_load` and `ui_set` draw on it as on a board's panel, so one layout fits both.
  `snapshot` does not exist here.
- In a flow it is the block `show` ([14 §14.5](14-flows.md)).

### Sound: `GET /v1/node/audio/{play_id}`

`speaker` is `fr.audio_out`. `audio_play` offers the page what it offers a board, and the page fetches it here with its
token, once. A browser makes no sound until somebody has pressed the page: until then `tone` and `play` are `BUSY`.

### The page

- `/device` is a static page with a strict content policy: its own scripts, styles and fonts, connections to this port
  and this hub's own `https` addresses only, frames for what is shown. `503` with what to do when it is not built.
- How it finds the secure address, and what it does when its own address is gone: §13.12.
- **START** is the press a browser wants before it gives sound; any press of the page counts.
- `button` is the whole screen, except on a page of your own and on a layout, which take their own touches. Space and Enter press it too.
- A window of another size is another panel (`width` and `height` are traits): the device comes back anew, within a second.
- It keeps its token, id and settings in the browser's storage. The same browser paired again is the same device, with its alias. A
  browser that lost its storage is a new device.
- The clock is the temporal core's (`packages/time`), as the dashboard's. Earth units are off until its panel's switch turns them on.
- FORGET in its panel is `DELETE /v1/me`.
- The secure page shows no plain `http` page in its frame: the browser forbids it, and the hub refuses it in those words. The
  hub's own (`file`, `html`) are not concerned. A device that is to show plain `http` pages stays plain: open it once at
  `http://<hub>:7424/device#plain`.
- A page of your own may find itself 0 by 0 while it loads (seen in Chrome). Draw on `resize` too.

## 13.12 The client port over `https`

A browser gives a page the camera, the microphone and a word to keep the screen on only when it calls the page secure:
`https`, or an address on the same computer. So the hub speaks both: 7424 plain, 7425 `https`, the same routes.

- **The certificate is the hub's own** (`records/cert.ts`), made at its first start: a root that signed one certificate, for this
  hub's name (`<host>.local`) and address, and whose private key is then thrown away. The root is also marked good for that
  name and address only. So a device that trusts it trusts this hub and nothing else, whoever has the hub's disk.
- **What a person does, once a device: install the root** ([design https-h1](../design/https-h1.md)). `GET /device/hub.crt` on either port gives
  it (`application/x-x509-ca-cert`, no token), and the page shows the steps for an iPhone or an iPad, a Mac, Windows, Android
  and other systems. From then on there is no warning. On the hub's own Mac **`fr records cert --trust`** does it: for the user
  who runs it and for web pages only, after macOS asked for their password, and not before the certificate is the one the
  hub says it has. It is the CLI's alone: no op installs a certificate.
- Without it, a computer or an Android device warns, and goes on past the warning's details; Chrome asks again after some days. An
  iPhone does not give a page that was let through like that its camera (*others report it, not tried here*).
- **The page finds the secure address by itself.** Loaded at a plain address it reads `https` from `GET /v1` and quietly asks for
  `/v1` at each name there. The best one that this device trusts, and that answers as the same hub, is where it goes on, as
  the same device (`POST /v1/me/move`), or with the pairing code nobody used yet. So the QR code of PAIR leads to the camera
  without a button. It takes 1.5 s at most; where nothing is trusted the page stays plain, as before. `#plain` turns it off.
- **The page stays in the browser** (`packages/device-page/src/sw.ts`, a service worker, served as `/device/sw.js`). At its next visit the
  hub is asked first; when it does not answer within 3 s the kept page opens. It keeps the files of the build and nothing of
  the hub. Another build replaces it at the next visit. A browser keeps it only for an address it trusts.
- **Another address takes over.** The secure page keeps the names from `GET /v1`, and gives them to the library as further addresses of
  its hub. So a page opened at a name or a number that leads nowhere today comes online over the next one, as the same
  device, with its camera. Refused there (it is too old a copy, or was removed), it goes on to that address itself.
- **It ends** after about two years, the most Apple allows, and cannot be renewed, since the root's key is gone. The hub warns
  30 days before and makes another when its time is over, or when the hub has another name. Who installed the old one
  installs the new one. Another address alone makes no new one: it is by name that devices come.
- `record_status` and `hub_status.records` have `https {port, url, names, until, fingerprint, error?}`. **`fr records cert`** shows it,
  **`--renew`** makes another now (op `client_cert`, on the hub's own machine only).
- It is kept in `FR_HOME/https`, for its owner's eyes. While the machine's clock is not set, none is made.
- A failure here stops neither 7424 nor the hub: the reason is in `https.error` and the log (`client_https_failed`).

## 13.13 The page as an app's screen

An app that is a device (§13.10) can lend its screen: an instrument of the kind `FR_NODE_SCREEN`, an `fr.display` with the traits `page` and
`lent`. The app draws nothing itself. It opens the hub's page (§13.11) in a web view, in a mode where the page is no device but only draws, and
stands between the page and its node.

```
hub ──fr.display show──▶ the app's node ──on_show──▶ app ──fractonicaScreen.show──▶ page
hub ◀──event showed───── fr_node_showed ◀── app ◀──────{ how: 'up' }──────────────┘
hub ◀──────────── what it shows, the live view, a widget and its answers ─────────▶ page, with its own key
```

**The page's key.** `POST /v1/me/screen` (scope `node`, the client is a device) answers `201 { "key": "fs_…", "page": "/device" }`. The key opens three
things and no more, for as long as the client is paired: what this device's screen shows (`GET /v1/node/shown/…`), the live view it was told to show
(`/v1/stream`), and its widgets (`/v1/node/widget/…`, §13.14). It is the same each time it is asked for. The app's own token never goes to the page.

**The address.** `http://<hub>:7424/device#screen=<key>`, on the address the app talks to. The page takes the key out of the address at once.
Nothing of what comes after `#` reaches a server. A hub without this mode shows its usual page there and never says `ready`: `GET /v1` has
`"screens": true` where it is.

**App to page**, all on `window.fractonicaScreen`, in the page's own world of the main frame. Each answers a promise (`callAsyncJavaScript`):

| Call | |
|---|---|
| `show({ what, text, color, emoji, for_ms, show_id })` | as `fr_node_show` has them, `what` as its word. Answers `{ how }`: `up`, `unsupported`, `busy`, `failed`, `not_found`, `invalid_args` |
| `earth(on)` | EARTH or PURE |
| `close()` | the person put it away (×): an open widget ends as declined, and the clock is there again |
| `bare(on)` | true: the app has its own things at the edges, so the page leaves the safe areas free of ink |
| `recording(id, state)` | how a recording the page asked for stands. `wait`: the app opens the microphone, or iOS asks the person. `runs`: it records from this moment. `over`: it ended by itself, its longest time was up or a call came; what there is stays with the app until the page's `stop` |
| `voice(id, { type, base64, ms })` or `voice(id, null)` | the recording it asked for, or none. `null` before a `stop`: it cannot record, or may not |

**Page to app**: `webkit.messageHandlers.fractonica.postMessage({ t, … })`. **The app takes a message only when `frameInfo.isMainFrame`**: a page of
somebody's own runs in a frame inside, and can call the same handler.

| `t` | |
|---|---|
| `ready` | `{ v: 1 }`: it can be told what to show. Before that `fractonicaScreen` may be missing |
| `showing` | `{ what, words }`: what is on the screen, at the start and at each change, also by itself: `fr_node_set_showing()`. A widget over something is `widget` |
| `press` | `{ down }`: somebody presses the clock or a text with nothing on it: the app's button, if it is switched on |
| `voice` | `{ id, do: 'start' \| 'stop' \| 'drop' }`: record with the app's microphone; a page from plain `http` has none. After `stop` the app calls `voice(id, …)`, after `drop` nothing |
| `key` | the hub did not take the key: ask for it again, and load the page anew |

**What the app does**

- **It says how a recording stands**, from the first moment: `wait` at once when it is asked, then `runs` or `voice(id, null)`. The page counts from `runs`, and
  after `over` it asks for what there is by itself. `recording` is younger than the rest: an app calls it only where it is there
  (`fractonicaScreen.recording?.(id, state)`), and the page takes an app that says nothing for 0.3 s for an older one, which records already.
- It keeps what comes before `ready`: the last thing to show and the last widget, each with its `ref`.
- It loads the page anew when the web view's process ended or the page did not load, a little later each time, and says what it waits for.
- It answers with `fr_node_showed()` in any case; no answer within 10 s is `failed`.
- The page remembers what it shows and has it again after it is loaded anew. A widget the hub sends again by itself, whenever the device comes back.

## 13.14 Widgets

Something to see and to answer on a screen that is a page, over whatever it shows ([design screen-s1](../design/screen-s1.md) D5): a question, a form, a
quiz, a chart. It is put together from parts, not programmed; the parts are `WIDGET_PARTS` (`packages/protocol/src/widget-spec.ts`), and
`fr widget parts` prints them. The hub keeps it, the page draws it, and the answers go to who asked and nowhere else.

```
widget_show ──▶ hub keeps w_7f3c0a12 ──show {widget, show_id: n}──▶ screen ──GET /v1/node/widget/n──▶ the parts
widget_wait ◀── answers, files ◀──────── answered ◀──PUT answers, POST files, POST end────────────── page
```

**How it stands** (`state`, and the event `widget.state {widget, instance, state}`, which never says what was asked or answered):

| | |
|---|---|
| `waiting` | not on the screen yet; `why` says what it waits for: the device is away, another widget, a switch |
| `shown` | on the screen |
| `answered`, `declined`, `expired`, `ended` | over: answered; NOT NOW or ×; its time (`for_s`) was up; `widget_end`, or the device is none any more. With `unfinished` the answers are what there was |

- **One is on a screen at a time**; the next waits. One for a device that is away is sent when it is back, and one that was up is sent again after
  the page was loaded anew or the hub restarted, with the answers given so far.
- **It lies over what is shown**: the property `showing` says `widget`, and afterwards again what is there. `screen_show` goes under it.
- **Files a widget shows** (`image`, `video`, `sound`: an absolute path of the hub's machine, or `entry:<record id>`) are copied beside it when it is made.
- **The answers**: a `choice` with `many` is a list, a file answer a list of `{file, name, type, size}`, a `point` `{x, y}` from 0 to 1.
  Pages that went off again (`if`) leave no answers. At most 2 GiB a file and 200 files a widget.
- **A quiz**: the page is told that a part can be judged, and not what is right, until it asks for a verdict (`quiz: each`) or the widget is over (`end`).
- They are kept 30 days after they ended, in `FR_HOME/widgets/<id>/`. `widget_remove` deletes one with its files. With `feed` the answers become an entry
  of the Feed.
- No LAN client may call the `widget_*` ops: a description names files of the hub's machine, and an answer is a path of it.

**The routes** are for the page, with the device's token or the key of its screen (§13.13), for a widget of **its own** device; `404` for any other. Once it is over
only `GET` answers, and everything else is `409`.

| | |
|---|---|
| `GET /v1/node/widget/{n}` | what to draw: `title`, `from`, `pages` (files as paths of this port), `answers`, `verdicts`, `quiz`, `state`; or `html`, the path of its page |
| `PUT …/answers` `{name: answer or null}` | what stands there now; `400` for what is no answer to that part |
| `POST …/check` `{part}` | `quiz: each`: `{right, answer?, because?}`, and the answer stands |
| `POST …/files?for=<part>&name=<name>` | the body is the file: `201 {file, name, type, size}`, as the answer names it |
| `POST …/end` `{how: answered or declined, answers?}` | `{state, quiz?}`; `400` when something is still open |
| `POST …/say` `{value, last?}` | a page of one's own: something on the way, or with `last` its answer. At most 64 KiB |
| `GET …/shown/{file}/{ticket}` | a file it shows, without a token |

**A page of one's own** (`html`) runs in a sandboxed frame without an origin, and has `fractonica.answer(value)`, `.say(value)` and `.close()`.
The page around it hears them by `postMessage` and calls the routes; the frame has no token and no way to the hub.

## 13.15 Apps on a device

An app runs in the page that is a device's screen: in a browser (§13.11) and inside a phone's app (§13.13), without a new build of that app
([designs device-apps-d1](../design/device-apps-d1.md), [d2](../design/device-apps-d2.md), [d3](../design/device-apps-d3.md)). The programs that run on a hub (`fr app`) are others. Boards have no page, so no app runs on one.

| | the screen | the app |
|---|---|---|
| `device_app_launch` | it is in front; an app that was there is closed | started, if it was not running |
| `device_app_close` | the clock | goes on in the background if its kind says `background`, else it is over |
| `device_app_shutdown` | the clock, if it was in front | over; the files it keeps on the device stay |

- **Launching** is the `show` every screen knows (`page`, with a `show_id`); under that number `GET /v1/node/shown/{id}` answers `{what: 'app', app, name}`.
  A device that is away is `DEVICE_OFFLINE`; closing and shutting down it learns when it is back.
- **What is there for a time** (`for_s`, a sound, a widget) lies over the app, which is there again afterwards. Anything to stay, or the clock, closes it.
- What should run is kept in `FR_HOME/device-apps/state.json` and by the page, so it outlives a restart of either, and the page needs no hub to have its app again.
- A phone's app that was closed and opened again shows its own clock: when it is back (`device.online`) and says so, the hub launches the app that is in front on it once more.
- A LAN client with the scope `devices` may call these three. `device_app_list`, `device_app_make`, `device_app_remove`, `device_app_set` and `folder_list` name folders of the hub's machine and stay closed.

**The routes** take the device's token or the key of its screen, and speak of **its own** device only. For an app that neither runs there nor is shown by a Mixer that does: `403`.

| | |
|---|---|
| `GET /v1/node/apps?rev=&seen=&wait=` | `{rev, apps: [{app, kind, title, set, settings, state: 'coming'\|'front'\|'background', show_id}], parts, known, inbox}`. `set` is every setting as it stands (of a path only `set` or empty), `settings` another text whenever one is; `parts` are the apps its Mixers show, `known` the names of all apps of the hub. Held up to 30 s until `rev` is another or something is in the inbox. `seen` is the last `n` of it the page has |
| `POST …/{app}/state` `{state: 'background'\|'off', show_id}` | the person at the device closed it. Of an earlier launch it changes nothing |
| `PUT …/{app}/report` `{have?, of?, note?}` | what `fr device-app ls` and APPS say of it |
| `POST …/{app}/say` `{value, to?}` | to the same app on other devices, at most 16 KiB; `{heard}` says how many. Only if its manifest `uses.devices` |
| `POST …/{app}/command` `{device, instance?, command, args?}` | what a LAN client with the scope `devices` may send, decided in the same place. Only if its manifest `uses.devices` |
| `GET …/{app}/photos`, `…/photos/{key}` | a Slide Show's: `{photos: [{n, key}]}` and one of them. No path of the hub's machine is in either |
| `GET …/{app}/texts` | a Reader's: `{texts: [{text, by?}]}`, in order |

**Kinds and apps.** A kind is a program (`slide-show`, `reader`, `clock`, `mixer`), an app is one of a kind with a name and settings of its own. Every kind has one
from the start, called as the kind is; `device_app_make` makes more. A kind declares its settings; each is a text in one written form, checked by the hub, and
nothing set means as from the start.

| setting | written |
|---|---|
| `span` | a whole number and a unit: `5μ`, `1λ`, `2ι`; `1 Flavon` is read too |
| `color` | `#rrggbb`; empty: the design's |
| `choice`, `many` | a name; names with commas |
| `path` | absolute on the hub's machine; it never goes to a device |
| `program` | lines with `;` between: `<app> <span> [once] [ascent] [peak] [descent] [valley] [every N] [from K]` |
| `marks` | `<unit> [ascent] [peak] [descent] [valley] [every N [from K] \| at <numbers>] [in helion\|nuclide\|delta]`, units `nuclide` to `flavon`, numbers from 1 (`device-apps-marks.ts`) |
| `wake` | lines of `marks` with `;` between, each with `for <span>` or without |

**Waking.** Every kind has `wake`. At its moments the hub launches the app on each device where it runs in the background and that is there; after `for`, or when it is closed, the hub
launches what was in front before, else the clock is back. Closed, it stays behind until its next moment. A run in `device_app_list` has `wakes` (background: when next), `woken` and `until`
(front by itself, until when), in Unix seconds.

**A kind** is an entry of `DEVICE_APP_KINDS` (`packages/protocol/src/device-apps.ts`), a module of the page (`packages/device-page/src/apps/`, `AppModule`) and, if it needs any,
routes of its own (`packages/hub/src/device-apps/routes.ts`).

**Slide Show** has photo `n` for the `n`-th moment of its `period` in a round: from the start 1 to 308, Helion `⌈n/4⌉`, then its start, peak, node, valley. **Reader** has text `k` for moment `k` in the
same count, round again when there are fewer; with more, a moment's texts take turns. **Clock** has the standby faces in turn. **Mixer** shows these: in each phase
first the lines that are `once`, then the others round and round until its end; an app with nothing to show gives its turn to the next. All is reckoned from the
moment (`device-apps-mix.ts`), so every device shows the same. Photos are fetched once and kept in the page's IndexedDB; the hub makes a large one, or one no
browser shows, a JPEG of at most 2560 points (`FR_HOME/device-apps/<app>/`), and never changes the folder.
