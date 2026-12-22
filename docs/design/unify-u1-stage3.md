# UNIFY-1 stage 3: the app as a device, and the boards in the app

> **As built (2026-12-22): the hub's side (`devices`) is built.** The app's side (`ios`, §7) was built the same day and has
> its own note there, `ios/docs/design/unify-u1-stage3.md`. The owner chose this stage on 2026-12-21 ("Boards in the
> app") and approved the note on 2026-12-22 ("Build stage 3"); §8's three questions keep their *assumed* answers. Nothing
> is committed. The owner restarted the lab hub on this code the same day; uriel runs the registry before it.
>
> **Where it is.**
> - The registry: `lan` on 70 of 153 ops (52 `devices`, 18 `admin`, 83 nobody), the scopes `devices` and `node`,
>   `packages/protocol/src/lan.ts` (the commands and topics a client may not send). `REGISTRY_HASH` `c60ed75aa906` →
>   `0ff812bfa7ef`, inputs `55e325893660` → `caa5d41eb0b6`.
> - The client port: `packages/hub/src/records/fleet.ts` (ops, app socket, what a client may do),
>   `records/node.ts` (a client as a device), `registry/boards.ts` (what is no board).
> - The node: `firmware/components/fr_embed` (`fr_node.h`, the Swift example, a README), `Package.swift`, and
>   `fr_posix`'s `node_link.cpp`, `Runner::loop()` and the lookup's thread.
> - The contract: spec [13](../spec/13-clients.md) §13.9 and §13.10, [13a](../spec/13a-lan-ops.md) (generated),
>   [03](../spec/03-firmware.md) §3.10, [06](../spec/06-identity-ota.md) §6.3. The manual, section 26 "Your phone in
>   the fleet".
>
> **Decided while building** (each adds to the text below, or differs from it):
> 1. **An operation is not the whole question.** `command_send` is open to `devices`, and carries every command. So a
>    second table says which commands need `admin` as well (a board that erases, reboots or is rewired) and which no
>    client may send, and which message topics are the hub's own (`fr.adopt`). It is in 13a too.
> 2. **An `admin` operation needs `devices` as well**: `admin` alone, a record store's administrator, drives nothing.
> 3. **A client sees and cancels its own jobs only**, unless it has `admin`.
> 4. **The table is a page of its own, 13a**, not a block inside spec 13, which is written by hand.
> 5. **An app's row has the tag `app`** (D5 said only "not `new`"). Another hub of the network knows an app's row by it.
> 6. **The device id must be locally administered**, and the hub refuses any other. That keeps a client off a board's
>    row whatever it asks for.
> 7. **Revoking keeps the address** (D5 said it takes it away): the row stays with `provisioned: false` and its `addr`,
>    which goes to nobody else, and the same id paired again has it back. An address given out twice could reach the
>    wrong device through an old binding.
> 8. **On two hubs of one network** an app is one device. The hub that enrolled it owns its end: revoking its client on
>    the other hub changes nothing in the fleet.
> 9. **Pairing never fails because of the device**: the client gets its token and `node: null` with `node_error`.
> 10. **`DELETE /v1/me/node`** exists: an app stops being a device and stays paired.
> 11. **`fr-app/1` gained the result status `forbidden`**, which only the client port answers.
> 12. **D6 goes further than words.** An app or a Linux program is left out of an update of `all`, and the answer says
>     so (`left_out`); only a selector that names nothing else is refused. Before, one Linux node made a fleet-wide
>     `ota` fail, so that behaviour changed too.
> 13. **0 mV without a cell is "not measured"** in `battery_status`, in the `power.*` events, in the CLI and on the
>     dashboard, for any such board, not only a phone.
> 14. **The hub's name is looked up on a thread of its own** in `fr_posix`. On this Mac a `.local` name nobody
>     answers for takes 5.0 s to fail, and it held the node's one thread: an app's stop would have hung as long. After
>     4 s the hub's IPv4 is used, which the pairing's answer carries. This changes a Linux node too.
> 15. **`fr.node.reboot` starts the node again inside the program**; the program goes on.
> 16. **A device without a battery says so** (`has_battery`): a Mac or a simulator has no instance `battery`, in place
>     of one that is empty.
> 17. **The package is built without the debug hooks**: an app takes no `inject`.
> 18. `ws` 8.22.0 is the hub package's own dependency, as D4 expected; nothing was downloaded.
> 19. **A POSIX node never used UDP, and now does.** `UdpLink` learns the hub's address when TCP connects, and nothing
>     told `Net` that the link had come up, so every frame went over TCP and the hub warned of a firewall
>     (`udp_blocked`) that was not there. The defect is older than this stage (it is in the committed `links.cpp`), so
>     the Linux node has it until it runs a new build. Found on the dashboard, with the Swift example as the device.
> 20. **The app socket's welcome says what the client may send** (`may.commands`, by capability). The `ios` session asked
>     for it the same day: the catalog does not say what is open on the LAN, so an app drew controls that the hub then
>     refused. It comes from the table the hub checks with, and `/app` on the hub's own machine does not have it.
> 21. **`fr` takes scopes and kinds with commas** (`cli.commas` of an op; only fields whose items cannot hold a comma).
>     The manual gave `--scopes read,write,…`, which `fr` passed on as one word and the hub refused; the owner met it on
>     the lab hub. Every command of the manual's sections on records and on the phone was then run as written against a
>     private hub.
>
> **Results (2026-12-22, this Mac; private test hubs only).**
> - `pnpm typecheck` clean; `pnpm fr gen --check`: 247 files, 0 stale.
> - vitest: `protocol` 554, `cli` 221, `sdk` 35, `dashboard` 352, `time` 45, `host` 33, all passed. `codegen` 318 of 319:
>   the one that fails is `board.test.ts` "c5m-thumper generates…", of the uncommitted THUMPER-1 round.
> - `hub`: 1987 of 1989 in the whole run (before decision 20; the `records` and `app` suites ran again after it, 119
>   passed). The two that failed pass when run again, and neither is this stage's code:
>   - `provision-for-hub.test.ts` reads a board's presence before its handshake is over. On a loaded Mac it failed in 4
>     runs of 14 here and in 4 of 14 on the committed code, at the same lines.
>   - `display-epaper.test.ts`: Chrome was still writing its profile while `chrome.ts` removed it (`ENOTEMPTY`). It was
>     seen on this checkout only (0 of 6 on the committed code), but `display/` is unchanged here.
> - `cli`'s `serial.test.ts` ("idf runs idf.py…") failed twice in later runs and passed in the others, with one more op
>   call than the test expects. `serial.ts` is unchanged here; a lease renewal on a slow start is the likely cause
>   (*inferred*, not reproduced on purpose).
> - `node tools/host-test.mjs`: 1176 C++ tests under ASan and UBSan, then the Swift package and its program as a device
>   of a private hub. In an earlier run on a loaded Mac, two camera tests failed; they pass alone, and fail now and
>   then under load. `--embed` also compiles the package for iOS.
> - The dashboard in a browser, on `tools/dash-dev.ts` with the Swift example paired: online, "not measured" in place
>   of the volts, IDENTIFY reaches the program.
>
> **On the bench (2026-12-22, read from the lab hub with `fr`).** The owner's iPhone, given the two scopes, is the device
> `iphone`: online, its TCP session up and its UDP arriving, its battery at 30 % and charging, no volts.
>
> **Not verified.** On the phone: whether it finds the hub by its `.local` name or by the stored address, `identify`, what
> iOS does to the node's thread when the app leaves the screen, a board driven from the app. The Linux node: `fr_posix`
> builds with its own CMake file here, and was not run on the UNO Q (decisions 14 and 19 change it). uriel.
>
> **Left as it is**: on the dashboard an app's link says "not on Wi-Fi" (it reports no signal strength), and its battery
> panel offers calibration, the load and the gate, which the device answers with `unsupported`.
>
> **Left on the bench, each step with the owner's go-ahead**: identify on the phone; a board driven from the phone; uriel.
>
> The text from §1 on is the design as approved. §2 says what was tried before writing it; that trial's code is not in
> the repository, `fr_embed` took its place.
>
> It follows [unify-u1.md](unify-u1.md) (D4, D5, D6 and the stage table) and changes two things in it, both from what
> the trials found: **D3 here** (some operations stay at the hub's own machine whatever a client's rights) and **D8
> here** (what `fr_posix` lacks for a program that is not a Linux service).

## 1. What works afterwards

1. The owner pairs the phone once (QR or code). The phone is then **a device of the fleet**: it is in `fr devices ls`
   with its battery, the command `node identify` taps it, and it goes offline when the app leaves the screen.
2. The app **sees and drives the boards**: the same list, presence and values the dashboard shows, and the same
   commands, over the client port with its own token.
3. A Swift program gets both with a few lines: the node runtime is a Swift package of this repository, and the fleet
   is two routes of the client port.

Two repositories. This note is the hub's side and the node runtime (`devices`). The Swift modules and the screen are
`ios` work (§7); the contract they build on is spec 13, written here first, as stage 1 was for stage 2.

## 2. What was tried (2026-12-21, this Mac, private test hubs only)

| Question | Result |
|---|---|
| Does the hub take a device that is no board? | Yes, today. `device_enroll` with a made-up id (`02…`, locally administered), an alias, board `apple-iphone`, profile `fractonica` and no chip gives a row with an address. Without a stored network it refuses (`ENV_MISSING`). The row carries the tag `new`. |
| Does such a node connect? | Yes. A C++ test node saying chip 255 came online with that identity. The row keeps the board and profile enrolment gave it; what HELLO says does not reach the row. |
| Does SwiftPM build the node runtime? | Yes. The 81 files of `fractonica-posix.cmake` without `runner.cpp`, with cJSON and a 200-line C interface, as one target (C++23): `swift build` for macOS, `xcodebuild` for iOS and for the simulator, all succeeded. It also builds without `-fno-exceptions -fno-rtti`, so no unsafe flags are needed. |
| What did the link need? | `fr::core::link_info()` and `hub_session()`: `fr_posix` has no answer for them. A Linux node links only because its linker drops the services that ask. |
| Can a Swift program be a device? | Yes. A Swift executable on that package joined a private hub: online in `device_list`; instance `battery (fr.battery)`; `battery_status` 80 %, charging, level ok; `node.identify` reached the Swift callback; a change to 15 % unplugged arrived with its events (level low); stopping it sent a BYE and the hub showed it offline. |
| What does a battery without volts look like? | `mv` 0, no cell, no chemistry, estimates empty. Nothing on the hub acted on the 0 (the cell tracker needs an installed cell). `load` answered `unsupported`. |
| Is a phone safe from flash and OTA? | Only by accident: `ota_deploy` refused with "no artifact". No rule names such a device. |
| Can the client port carry the app socket? | Not as it is: the port is plain `node:http`, and `ws` is installed only as a part of Fastify's plugin, so the hub package cannot import it. |
| Which hub hands out addresses? | The lab hub is its network's registrar (read with `fr net get`), so enrolling there asks nothing of uriel. |

Not tried: anything on a real iPhone (a raw socket to the node port under the Local Network permission, a `.local`
name through `getaddrinfo`, what iOS does to the thread on suspension); a member hub asking the registrar from the
pairing route (the mechanism exists and is tested for `device_enroll`).

## 3. Decisions (proposed)

**D1. Two new scopes: `devices` and `node`.** `devices`: see the fleet and drive it. `node`: be a device of it. A
remote control needs the first, a sensor logger the second, the owner's phone both.
- `fr records pair` gives `read, write, search, devices, node` by default: a paired app is the owner's own unless
  told otherwise. A script still names its scopes (`--scopes write`), as the manual shows.
- A client paired before keeps what it has. `fr records clients` shows it; `client_update` changes it; the app
  reads them from `GET /v1/me` and enrols then (D5). The owner's iPhone needs one `fr records client set`, or a new
  pairing.
- `pairing_make` and `client_update` list the scopes in their input, so both change in place and
  `REGISTRY_INPUTS_HASH` moves with `REGISTRY_HASH`.

**D2. Operations over the client port: `POST /v1/op/<name>`.** The body is the operation's input and the answer is
the same Result envelope the loopback API gives. It runs through the hub's one dispatch point, so naming a hub
(`X-Fr-At`), boards held by another hub, jobs and cursors behave as for the CLI. The event `op.called` names the
client.

**D3. Each operation says who on the LAN may call it; the default is nobody.** A new field of the registry, `lan:
'devices' | 'admin'`. An operation without it answers `403` on the client port whatever the token.
- **`devices`**: reading the fleet (`device_list`, `device_get`, `capability_list`, `events_read`, the `wait_for_*`
  ops, `logs_read`, the status and read ops of each instrument, `job_get`, `job_wait`, `job_logs`, `hub_peers`, the
  `time_*` ops), and commands a board can undo (`command_send`, `message_send`, `binding_set`, `device_update`,
  tare and calibrate, the haptic ops, `rtc_sync`, `display_text`, `camera_set`, `job_cancel`).
- **`admin`**: the destructive ones that touch only the fleet (`binding_clear`, `storage_rm`, `camera_sd_delete`,
  the two `reset_calibration` ops, `device_adopt`, `device_hubs_set`, `ota_deploy`, the `app_*` controls).
- **Nobody** (the hub's own machine only):
  - an input that names a file or folder on the hub's machine. 16 operations have one (counted from the inputs'
    descriptions). Five read any file the caller names (`audio_play`, `storage_put`, `display_image`,
    `display_render`, `record_import`): on loopback the caller is the same person at the same machine, on the LAN
    it would let a token read the hub's disk. Three take a checkout (`build_start`, `deploy`, `test_run`). Eight
    write their result under the hub's own folder (`camera_snap`, `audio_record`, `storage_get`, …), where a client
    on the LAN could not fetch it anyway;
  - USB ports, builds and flashing (`flash_start`, `device_provision`, `device_reset`, `build_start`, `deploy`,
    `serial_*`, `port_*`, `diag_exec`, `test_run`);
  - the Wi-Fi password and the network's membership (`network_set`, `network_join`, `network_admit`);
  - the record and client ops. They have their own routes, under the client's own scopes and kinds; through
    `/v1/op` they would run as the hub's own client, which has every right.
- This narrows unify-u1 D6, which let `admin` flash and build from the LAN. A phone that takes a picture with a
  board's camera gets it as a record with a file in stage 4, not as a path.
- A test holds the whole table, so a new operation fails it until someone decides. `fr gen` prints the table into
  spec 13.

**D4. Live state: `GET /v1/app`, the app socket as it is (`fr-app/1`).** The hello's token is the client's token and
needs `devices`. The welcome, the events and `cmd` frames are those of `@fractonica/sdk`, so a Swift client follows a
protocol that has a spec and a reference client.
- A revoked client's socket closes at once, as its held requests do.
- Live streams (`/app/stream`: camera, audio, CSI blocks) are not in this stage.
- The port needs a WebSocket library. `ws` 8.22.0 is in the lockfile already, as a part of Fastify's plugin; the hub
  package would name it as its own dependency (a `package.json` and lockfile change, nothing new to download:
  *inferred*, to see at the install).

**D5. Enrolment: a `node` block at pairing, or `PUT /v1/me/node` later.** Both need the scope `node`.
- The block: `{ device_id, board, profile, alias? }`. The id is the app's own (12 hex digits, random, locally
  administered, kept in the Keychain: unify-u1 D4).
- The hub enrols it as `device_enroll` does a node without an ESP32 chip, with three differences: the row is not
  tagged `new` (the code was the owner's consent), it records the client, and the alias defaults to the client's
  name as an alias (`iphone`, then `iphone-2`).
- The answer adds `node: { device_id, addr, net, alias, alias_rev, epoch_floor, host, ip, port }`: what a flash
  would write, and where the node port is.
- One device a client. The same id again answers the same row. An id another client holds, or the id of a board
  the hub provisioned itself, is refused (`409`): a client cannot take a board's row.
- On a member hub the address comes from the registrar over the hubs' link, as for a board.
- **Unpairing or revoking** ends the node's session and takes the row's address away (the row stays, as a board's
  whose flash failed; *inferred* from `registry/store.ts`, to read before building). Pairing again gives it back.
- The node port asks for no credential, today as before. This note does not change that and does not hide it.

**D6. Flash, OTA and deploy refuse a device without a chip in words**: "an app updates through its store". Today
the refusal is "no artifact", which reads as a missing build.

**D7. The phone's battery is `fr.battery` with no voltage.** `percent`, `charger` and `level` (low at 20 %, critical
at 10 %); `mv` is 0; `calibrate`, `load` and `gate` answer `unsupported`. No new capability, so `CATALOG_HASH` stays.
- `battery_status`, the CLI and the dashboard show a 0 mV reading without a cell as not measured.
- To check while building: what the dashboard and the hub's warnings say when such a battery is low.

**D8. The node runtime as a Swift package: `devices/Package.swift`, product `FractonicaNodeCore`.** One C++ target
over the source set `fractonica-posix.cmake` names, plus a new component, `firmware/components/fr_embed`: the
runtime inside another program, behind one C header.
- `fr_node.h`, first version: start (data folder, identity, hub address, board, profile, version), stop, the
  battery's values in, and callbacks for identify, the link going up and down, and a log line. Instances are fixed:
  `node` and `battery`. Swift never sees C++ or the envelope.
- The node runs on its own thread. Stop sends BYE `sleep` when the app leaves the screen and `shutdown` when it
  quits.
- `fr_posix` gains what the trial had to supply: `link_info()` and `hub_session()`, a loop a program can stop
  without signals, and a `runner.cpp` that compiles on Darwin. A Linux node may then also use the services that ask
  about the hub link.
- `tools/host-test.mjs` builds the package and runs its example against a private hub on a Mac, so a change that
  breaks the app's node fails here, not in Xcode.
- Later, not now: `fr gen` writes the C interface and Swift protocols for every capability, so an app adds a button
  or a camera in a few lines (unify-u1 D5).

**D9. Documents, with the stage.** Spec 13 gains the fleet for a client (the two routes, the scopes, the generated
table) and enrolment; spec 06 gets enrolment by pairing; spec 03 the embedded runtime; the manual a section "Your
phone in the fleet"; `fr_embed/README.md`; AGENTS (the `lan` field as a rule: every op decides it); README's ports
and security text.

## 4. What changes in the protocol and the ports

- No new port. 7424 gains `POST /v1/op/<name>`, `GET /v1/app`, `PUT /v1/me/node`, and a `node` block in `POST
  /v1/pair` and its answer.
- `REGISTRY_HASH` and `REGISTRY_INPUTS_HASH` move (D1, D3). The lab hub, uriel and the CLI update together, each
  with the owner's go-ahead.
- The node protocol and the catalog do not change. The app socket's protocol does not change.

## 5. Risks

- **The table of D3 is 153 decisions.** A wrong `devices` on an operation that can harm is the risk. The rule above
  decides most; the rest default to nobody, and the table is in the spec for the owner to read.
- **A phone that sleeps.** iOS suspends the app's sockets. If the BYE does not leave in time the hub sees a timeout,
  as for a board that lost power. Not tried on a phone.
- **Local Network permission** covers the client port today. A raw socket to the node port should fall under the
  same grant (*inferred*).
- **`node` in the default scopes** means every app paired without `--scopes` may add one row to the registry. It is
  one row a client, and revoking removes its address.
- **Two sessions build this.** The `ios` side starts from spec 13, not from this note, so the spec is the first
  thing written.

## 6. Not in this stage

Live streams to a client; a board's files and pictures on the phone (stage 4, as records); more instances than
`node` and `battery` (buttons, the camera, the microphone); generated Swift for capabilities; the phone as a hub
(stages 5 and 6); a credential on the node port; Android.

## 7. Tasks

**devices (this session)**
1. The registry: scopes `devices` and `node`; the `lan` field and its table, with the test; both hashes.
2. The client port: `POST /v1/op/<name>` (rights, `403` for a closed op, the client as the job's origin), `GET
   /v1/app` (the token in the hello, closed on revocation), `PUT /v1/me/node` and the `node` block (D5), revocation.
3. `device_get` and `fr records clients` name each other's row; D6's refusals; D7's readers.
4. Spec 13, 06 and 03. From here the `ios` side can build.
5. `fr_posix` (D8), `fr_embed`, `Package.swift`, an example program, `host-test.mjs`.
6. Tests: the routes' rights and refusals; a record op through `/v1/op`; enrolment at pairing and later; id
   conflicts; a member hub; revocation; the Swift example against a private hub.
7. The manual, README, AGENTS, `fr_embed/README.md`. Checked here: typecheck, vitest by area, `host-test.mjs`,
   `fr gen --check`.

**ios (its own session, after task 4)**
- `FractonicaNode`: the package of D8, the device id in the Keychain, the battery from `UIDevice`, identify as a tap
  and a mark on the screen, start and stop with the app.
- `FractonicaClient`: enrolment, the fleet (operations and the app socket).
- The fleet on a screen: the boards with presence, a board's instruments with controls made from the catalog. Where
  it sits among Now, Journal and Clock is the owner's to choose in that session's own note.

**On the bench (each needs the owner's go-ahead)**: restart the lab hub on the new registry; give the paired iPhone
the two scopes; the phone in `fr devices ls`; identify; a board driven from the phone; uriel updated.

## 8. Questions for the owner

1. **What a paired app may do by default.** See and drive the boards, and be a device (*assumed*, D1). Or: only what
   `--scopes` names, as today.
2. **Flashing from the phone.** Never over the LAN in this stage (*assumed*, D3). The earlier design let `admin` do
   it.
3. **The battery.** `fr.battery` without volts (*assumed*, D7), or no battery until a capability made for it.
