# AGENTS.md — working in the Fractonica devices repository

The guide for a coding agent (or engineer) changing this repository. Two projects live here:

- **The device framework**, at the root: node firmware (ESP-IDF v6.1), hardware library, schema and codegen, the
  hub, the `fr` CLI and MCP tools, the SDK, the dashboard, the plugin. This file covers it.
- **The clock firmware**, in `clock/`: a standalone ESP-IDF 5.5 project with a host simulator. Read
  [clock/AGENTS.md](clock/AGENTS.md) before touching anything under `clock/`. It is to be folded into the
  framework in stage 5 of the merge plan (`HARDWARE-REVIEW.md` in the owner's workspace, not published).

To *drive* devices (devices, ports, build, flash, OTA, logs, tests) through `fr` or MCP rather than change the code,
read [plugin/AGENTS.md](plugin/AGENTS.md).

## 1. Rules

1. **Never flash, open a serial port or start a hub on port 7420 without the owner's go-ahead.** A running hub
   holds the ports of the boards in its registry with an exclusive lock (config.json `ports.mode` `adopted`; `all`
   takes every ESP32 and USB-UART port), so `idf.py flash` on such a port fails while it runs, and starting a hub can
   take a board from the owner. Tests start private hubs on random ports with their own `FR_HOME` and fake or virtual
   ports; keep it that way. To lend a port: `fr serial lease <dev> -- <cmd> '$FR_PORT'` (single quotes) or
   `fr serial idf <dev> flash monitor`; `fr ports` shows who holds what.
2. **The schema is the source of truth.** Change `schema/` (or `hardware/`, `firmware/profiles/`), then run
   `pnpm fr gen`; never edit the generated directories by hand (`packages/protocol/src/gen`, `packages/sdk/src/gen`,
   `schema/vectors`, `firmware/components/fr_proto/gen`, `firmware/components/fr_caps/gen`,
   `firmware/test/host/gen`). `pnpm fr gen --check` must report 0 stale.
3. **No personal data in commits**: no hostnames, home paths, device MACs, Wi-Fi names or passwords. The HIL bench as
   wired (`hardware/bench/lab.bench.yaml`) is git-ignored; `hardware/bench/bench.example.yaml` is the committed
   example with placeholder ids. Wi-Fi passwords never go on a command line (`fr net set --password-stdin`).
4. **Never edit the sibling repositories** (`../core`, `../web`, `../ios`) or the owner's workspace files
   (`../design`, `../reference`, `../SPEC.md`).
5. The temporal core (`../core`) owns every Fractonica number, name and text. The framework must not re-implement
   clock arithmetic (see the clock's rules in `clock/AGENTS.md`). In TypeScript it is `packages/time`: the web
   repository's `fractonica.wasm` and binding, vendored byte for byte and pinned by `packages/time/time.lock`. Never
   edit the vendored files; to take a newer core, update `../web` and run `pnpm fr gen` (it copies them and rewrites
   the lock; `fr gen --check` reports drift).
6. Do not push. Changes to `.github/workflows/*` need the owner to push them (the local token lacks that scope).
7. Security scope: a LAN lab, unauthenticated (README "Security"). Do not describe it as more. The client port's
   tokens (rule 11) say which client is calling and what it may do; they cross the network as plain HTTP.
8. **Every op declares where it runs among several hubs** (`target` in its definition, `packages/protocol/src/ops`;
   design multi-hub-m2 §7.1, §15): `device` (it runs at the hub that holds the board; name the board fields with
   `boards` when they are not `device`), `selector` (with `across`: `split`, `one`, `live` or `here`), `fleet`, `port`
   or `hub`. An op that takes a `since` cursor runs at the hub the cursor is from (§17): add it to `SINCE_OPS` in
   `peers/passing.ts`, and read the cursor only through `sinceSeqOf` (`events/index.ts`). An op with a path field says so in `files` (`out`: written where the op runs and pulled to the calling
   hub; `in`: fetched from it). Add the op to the list of its target in `packages/protocol/test/protocol-targets.test.ts`.
   An op reaches a hub through one point, `POST /api/v1/op/<name>` (`packages/hub/src/http.ts`), which asks
   `peers/passing.ts` where it runs: do not call a handler past it for a client. Do not change an existing op's input
   to add a feature: `REGISTRY_INPUTS_HASH` and the protocol tests' checkpoints pin them.
   **It also says who on the network may call it** (`lan`, design unify-u1-stage3 D3): `devices`, `admin`, or nothing,
   which is nobody and the default. Leave it out for an op whose input or answer names a path of the hub's disk, a USB
   port, the build tools, the network or a record. Add the op to its list in `packages/protocol/test/protocol-lan.test.ts`;
   `fr gen` writes the table (`docs/spec/13a-lan-ops.md`). What a client may send *inside* `command_send` and
   `message_send` is a second table, `packages/protocol/src/lan.ts`: a new command that erases, reboots or rewires a
   board belongs in it.

9. **The registry is one across the hubs of a network** (design multi-hub-m2 §5, §16; `packages/hub/src/registry/sync.ts`).
   A write to `devices` replicates by itself: nothing has to call anything, the scan finds it. A new column of
   `devices` is this hub's own until it is added to one of the parts in `sync.ts` (and then to its wire row and its
   tests); never add one that holds a secret or something about this machine (a port, a path). An address is only
   ever allocated by the registrar (`registry/alloc.ts`): do not call `prepareIdentity` for a board without one
   before `ensureAddress`. Do not move `REGISTRY_HASH` for a change that only replicates: the `registry` message has
   its own version (`REGISTRY_WIRE`).

10. **The bus carries the whole network, for those who ask** (design multi-hub-m2 §8, §17; `packages/hub/src/peers/events.ts`).
   `hub.events.subscribe(fn)` gets this hub's own events, and is what any part that acts on this hub's sessions uses
   (the router, bindings, OTA, a job). Only what shows a client the fleet subscribes with `subscribeFleet` and reads
   with `relayed: true` (`/ws`, `/app`, the waits, `events_read`): it also gets what the other hubs relay, marked
   `hub`. One part that acts does so too: the flows (`src/flow`, spec 14). A flow is kept at one hub only, so it acts
   once, on any board of the network. A new event type crosses when it has a `device`; one without a device, or one each hub makes for itself,
   needs a line in `crosses` and in §17.1's table. Never put a secret or a path of this machine into an event: every
   hub of the network and every `/ws` client reads it. The same goes for what a `quiet` sensor says (a phone's place,
   design phone-p1 D2): it is in the answer, the stream or the recording's file somebody asked for, and in no event, job
   result or log line; no command of `fr.sensor` is open to a LAN client. Do not move `REGISTRY_HASH` for a change to the `event`
   message or the stream channel: each has its own version in the hello (`EVENTS_WIRE`, `STREAMS_WIRE`).

11. **Records are the data plane, apart from the control plane** (design unify-u1; `packages/hub/src/records/`,
   spec 12 and 13). The store is `FR_HOME/records` (`records.db`, `blobs/`): nothing of it goes into `hub.db`, and the
   hub runs its devices when the store cannot be opened. API v1 on the client port (7424) is a contract that apps and
   workers outside this repository hold: add a field or a route, never change or remove one, and ignore what you do
   not know. `fx` comes from `packages/time` (rule 5): never compose a stamp or a name. A client's rights (scopes,
   kinds, whose record it is) are checked in `store.ts`: a new route or op calls the store's functions with a client
   (the ops with `store.local()`), never its tables. A token is answered once, to the client that redeems a pairing
   code: never store one (the store keeps its hash), log one, answer one from an op or put one in an event; record
   text stays out of events and logs too. The client port serves `/v1`, and one page: `/device`, which makes a browser a
   device (design web-device-w1, `records/page.ts`; it is here because it talks to this port). It carries nothing of the
   hub and no secret; put no other page there. The same port over `https` is 7425 (`records/cert.ts`, spec 13 §13.12): its
   root's private key is thrown away once it has signed, never keep it, and never install or trust a certificate on a
   machine for a test (Node is given the root; Chrome's warning is clicked, or a Chrome with a profile
   of its own is told to trust the one key, as `tools/device-trust-check.ts` does; `fr records cert --trust` is the owner's to run). A paired browser gets the scope `node` alone, and what it may fetch and
   watch is what its own screen was told to show (`screens/`, `records/web-node.ts`): never widen that to `devices`.
   The page inside an app has a key that opens still less (`POST /v1/me/screen`, spec 13 §13.13): never give it the app's token.
   A widget (`widgets/`, spec 13 §13.14) tells its page that a question can be judged, never what is right before it was
   judged. What was asked and answered is in no event, job or log line, and the `widget_*` ops stay closed to LAN clients.
   An app on a device (`device-apps/`, spec 13 §13.15) reaches other devices only if its kind says so, and no path of this machine goes to its page.
   What a client may do to the fleet is decided in one place, `records/fleet.ts`, which then calls `runOp` like the
   loopback API: never open a second way from the client port to a handler. A client that is a device
   (`records/node.ts`) never gets a board's row. `record_import` only reads
   its source; never point a test at a real journal folder (the suites build their own).
   A record's canonical JSON, its hash and the last-writer rule are pinned by `schema/vectors/records.json`, which
   `fr gen` writes from `packages/codegen/src/emit/records.ts`: that reference and `records/record.ts` share no code
   and change together, and apps outside this repository hold the same file. A feed cursor is good only with its
   epoch (spec 12 §12.6): the store begins one each time it is opened, so never write `epochs` rows by hand and never
   swap the store's files under an open store.

## 2. Setup

Node 24.12 or later, pnpm 11, uv (Python 3.12 for the esptool sidecar), and for firmware ESP-IDF v6.1 at the commit
in `firmware/idf-version.lock` (`~/esp/v6.1/esp-idf`).

```sh
pnpm install
pnpm fr doctor --fix     # host checks; writes the fr shim to ~/.local/bin, builds the dashboard
```

Everything TypeScript runs from source (`node --conditions=@fractonica/source`); the `dist/` exports are not built.
`packages/cli/bin/fr.mjs` starts the CLI that way; `pnpm fr` and the shim run it. A fresh Mac's steps are in
[docs/GETTING-STARTED.md](docs/GETTING-STARTED.md).
`source ~/esp/v6.1/esp-idf/export.sh` fails when Python 3.10 is first on PATH: `fr` captures its own IDF
environment (`packages/host/src/idf.ts`), or put the uv Python 3.12 first on PATH before sourcing it.

## 3. Checks (run before saying something works)

```sh
pnpm typecheck                         # tsc: root, packages/dashboard
pnpm test                              # vitest (no boards needed); under load run one area at a time:
pnpm vitest run packages/hub           #   packages/{protocol,codegen,sdk,host,hub,cli,dashboard,time}
node tools/host-test.mjs               # host C++ suite (ASan + UBSan); builds build/host-tests/fr_net_node,
                                       #   which the hub's interop tests use
pnpm fr gen --check                    # generated files: 0 stale
```

A firmware build of one profile without a hub:

```sh
pnpm fr gen firmware --profile c6w-scale --out <gen>
idf.py -C firmware/apps/node -B <build> -DFR_GEN_DIR=<gen> -DIDF_TARGET=esp32c6 -DSDKCONFIG=<build>/sdkconfig \
  "-DSDKCONFIG_DEFAULTS=$PWD/firmware/config/sdkconfig.framework;$PWD/firmware/apps/node/sdkconfig.defaults;<gen>/sdkconfig.board;$PWD/firmware/config/sdkconfig.build.debug" build
```

(`fr build --profile <p>` does the same through a hub.) The e2e and HIL gates in `tests/e2e` need boards and a
person or the HIL fixture: run them only when asked.

The clock: `cd clock/sim && make test`, and its own ESP-IDF 5.5 builds (`clock/AGENTS.md`).

The dashboard (`packages/dashboard`, stage 4) is drawn in the site's Astrolabe language:

- **The token rule.** Colours only from the site's token table, `src/design/tokens.js` (vendored byte for byte and
  locked by `tokens.lock`, like the core; `fr gen` refreshes it) plus the hub's one extension, the `fault` colour, in
  `src/design/hub-tokens.ts`: `var(--c-*)` in CSS, never a hex, `rgb()` or colour name. Dark only, no bold, nothing
  that pulses or blinks, no bars or percentages. Two faces: `--font-reading` (ids, paths and firmware too, with
  tabular figures: the `.mono` class) and `--font-caps`; the monospace stack only for what a person copies (`<Code>`,
  `<code>`) and the log terminal. `test/design-rules.test.ts` fails on any of it.
- **Pure mode** shows only Fractonica units (no clock time, date, zone, Hz, metre or per cent, also in `aria-label`);
  Earth mode keeps the Fractonica value and adds the Earth one after ⊕. Any text the dashboard did not write (the hub's,
  a device's, the catalogue's, a guide's, a toast's) goes through `useHubText()` (`src/state/pure-text.ts`: `pureText`
  in pure mode, whose output always passes `pureSafe`; `earthText` in Earth mode); the Bench's through
  `pages/bench/said.tsx` (`useHeldText()`: `heldText` puts ⊕ where it holds a value back, never dropping a clause
  someone wires from). A relative time under one Blink is a word ("just now"), never a counting fraction
  (`src/time/wake.ts`).
- **The live link.** `src/shell/link.ts` says when `/ws` has been down a moment or the hub does not answer its status:
  the notices say so, presence reads as not known and `useAct` refuses at once. REST calls time out after 10 s
  (`runtime.ts`), except the long ops (`hooks.ts` LONG_OPS).
- **Layout.** `src/ui`: the primitives (Page, Section, Row, Bead, Button, StageRing, ErrorLine, Pending, FTime, Span,
  …; their README). `src/pages/<page>.tsx` and `<page>.css` (classes prefixed with the page's name), the page's parts
  in `src/pages/<page>/`, components two pages share in `src/pages/shared/` (a port's actions, the network form).
  `src/state/*`: pure logic, tested in node (`words.ts` is the one vocabulary for states, `checks.ts` the doctor
  checks, `ports.ts` the ports). `src/api`, `runtime.ts`, `hooks.ts`: the tested plumbing (reconnect, resume, jobs).
  `src/app.tsx`: the routes (hash history; old paths redirect).
- **The device page** is five sub-pages in one frame (`pages/device/frame.tsx`: INSTRUMENTS · WIRING · ACTIVITY ·
  FACTS · ENGINEERING) plus one page per instrument (`page-lens.tsx`, `/devices/$id/$instance`). WIRING
  (`page-wiring.tsx`) and the pins on each instrument row and page (`pins.tsx`, `state/pins.ts`) come from
  `device_pins` ([design wiring-w2](docs/design/wiring-w2.md)). An instrument is drawn by its
  capability's panel from the registry `pages/device/panels.ts` (`Lens`, `Headline`, `Quick?`, `covers?`):
  `panels/camera/*`, `panels/led.tsx`, `panels/display.tsx` (an e-paper panel adds `pages/device/epaper.tsx` with `state/epaper.ts`), `panels/stepper.tsx`, `panels/buzzer.tsx`, `panels/haptic.tsx` (with `state/haptic.ts`), else `panels/generic.tsx`. A new purpose-built panel goes
  there; `CapPanelProps` is built only by `usePanelProps`. Words and units of a capability's members live in
  `state/cap-words.ts` (a test fails on a `_x10`/`_ms`/`_mb`/… member it does not cover); a command whose field only the
  hub can issue (`state/hub-issued.ts`) is never a form, it renders `HubRuns`. No button under `pages/device` says
  "Send". The camera panel reads the `/app` token the hub injects into the dashboard's index (`api/app-token.ts`) and
  streams through `api/stream.ts` (only `@fractonica/sdk/wire`, `/camera`, `/audio` and `/samples` are bundled).
- **The Feed** (`pages/feed.tsx`): a block for each Helion, its wave over four columns, an entry in the quadrant it came
  in (`state/feed-helions.ts`: a quadrant holds its first instant; every boundary is the core's); or, chosen on the page, one continuous wave with the longer periods over it
  (`pages/feed/strip.tsx`, `state/feed-wave.ts`: a quarter is named by both its ends). An entry is drawn by `pages/feed/draw.tsx`: `TYPES[<type>]` if there is one, else by
  its medium. A drawing for a type of the owner's own is one line there.
- **A view** (`src/views/`, design phone-p1 D8, [08 §8.14](docs/spec/08-hub.md)) is one instrument shown live. The same
  component stands on the instrument's page, on the wall (`pages/wall.tsx`) and in a window (`pages/view.tsx`, no shell).
  `VIEWS` in `views/instrument-view.tsx` names the ones made for a capability; a capability without one gets its panel or
  the plain view from the catalog, so a new capability needs nothing here to open in a window. A view of something that
  streams uses `api/kept-stream.ts` and says how it is in the words of `state/kept.ts`; it never goes blank and never
  shows old data as live.

To see it with simulated devices and never a board or the lab hub:

```sh
node tools/host-test.mjs --fleet                                    # once: build/host-fleet/fr_fleet
pnpm -C packages/dashboard build                                    # after each change (or `watch`)
node --conditions=@fractonica/source tools/dash-dev.ts --url-file /tmp/hub.url   # a scratch hub + fleet; Ctrl-C ends it
#   add --camera for a fake ESP32-CAM (cam-esp32: live frames, a card; --no-card empties the slot; SIGUSR2 takes it offline and back)
#   add --stepper for a fake stepper board (stepper-c3: c3s-stepper's motor moving in time and its buzzer playing in time, done events; SIGUSR1 raises a driver fault;
#     its haptics too: the LIC `cap`, the solenoid `kick` and the vibration motor `buzz` (tools/fake-haptic.ts); SIGUSR2 drains the LIC to 3.0 V)
#   add --epaper for a fake e-paper board (paper-c6: c6e-paper's 400 x 300 `paper`, refreshes in the vendor's times, the ghost budget,
#     refreshed events, tools/fake-epaper.ts; SIGUSR1 also makes its next refresh time out). display_text and display_html need a Chrome.
#   add --phone for a fake phone (iphone: two cameras, a microphone, six sensors, a button, tools/fake-phone.ts). A GET to the address it prints
#     does what happens to a phone: /off/back, /taken/back, /open/back, /stop/mic, /leave, /back, /lose, /less/network, /off/motion, /press
node tools/dash-shoot.mjs --url "$(cat /tmp/hub.url)" --out <dir> /=hub /devices=devices   # PNGs at 1440 and 390
```

`dash-shoot` fails on any console error or warning (a CSP refusal included); `--mode earth` shoots Earth mode,
`--full` the whole scrolling page; `#/ui` is the specimen of every primitive.

## 4. Layout

| Path | What |
|---|---|
| `schema/` | `protocol.yaml`, `registry.yaml`, `capabilities/*.cap.yaml`; `vectors/` generated |
| `hardware/` | `boards/`, `drivers/`, `parts/`, `wiring/`; `enclosures/` (printed cases: STL, STEP, parametric source); `bench/bench.example.yaml` |
| `Package.swift` | the node runtime for iOS and macOS programs, over `firmware/components/fr_embed` and `fr_posix` (design unify-u1-stage3 D8): its source list follows `fractonica-posix.cmake` |
| `firmware/` | `apps/` (node, gateway, hwprobe), `components/fr_*`, `profiles/`, `partitions/`, `config/`, `test/host/` |
| `packages/protocol` | ops registry, frames, generated types; `packages/codegen`: the YAML → C++/TS/vectors generator |
| `packages/hub` | the daemon (serial, links, registry, jobs, OTA, bench modules: camera, audio, CSI, scale, power, fixture; `src/app-host`: the apps a hub runs, through a runner, systemd's units or the hub's own child processes, design apps-a2; `src/peers`: the link between the hubs of one network, the ops, jobs, files and firmware it passes on, the registry it replicates, and the events and live streams it relays, design multi-hub-m2; `src/records`: the record store, the client port (7424, over `https` 7425) with its tokens and pairing, the embedding worker's queue, search, and the import of the journal hub's data, design unify-u1, spec 12 and 13; `src/feed`: the Feed's timeline over the record store, design feed-f1, spec 12 §12.14; `src/flow`: captures, triggers and flows, design flow-f1, spec 14) |
| `packages/cli` | `fr` and `fr mcp`; `packages/host`: doctor, IDF env, pytools; `packages/sdk` (`/app`: `startApp()` for hub apps); `packages/dashboard` |
| `packages/node` | `@fractonica/node`: a device in TypeScript, for a browser or Node.js (design web-device-w1, spec 13 §13.11); `packages/device-page`: the page made of it, a Vite build the hub serves at `/device` on the client port. `node --conditions=@fractonica/source tools/device-page-check.ts` tries the page in headless Chrome against a private hub, `tools/device-secure-check.ts` its secure page with a made-up camera and microphone |
| `apps/` | example hub apps (`fr app new`, `fr app dev`, `fr app deploy`; [apps/README.md](apps/README.md)) |
| `packages/time` | the temporal core (vendored wasm and binding, `time.lock`), its readings and layouts: `fr time`, the `time_*` ops |
| `tests/` | `e2e/` gate scenarios, `sim/` virtual fleet, `spikes/` |
| `docs/` | `spec/` (start at its README), `design/`, `user-manual.md` |
| `clock/` | the clock firmware; its own AGENTS.md |

## 5. Known gaps

The review's findings still open (the clock on the framework, a setup command with prebuilt images, CI) are its
stages 5 and 6. Stage 2 (port policy, crash handling, `hub.db` growth, MCP safety, `fr` from anywhere), stage 3 (the
temporal core in the CLI and hub: `packages/time`, `fr time`, the `time_*` ops, `time.threshold` events, the SDK's
`HubError`) and stage 4 (the dashboard in the site's language) are done. Left for stage 5 with the clock: pushing time
to devices (`time_push`: since FACE-1 a node takes the hub's time from WELCOME, BEACON and TIME on its own, design
face-f1 D1), devices reporting their core version, a scheduler on thresholds, and a drawn face mirror. FACE-1 did
`fr clock` → `fr rtc` (`fr clock` stays an alias), `fr.face` (the clock on the e-paper panel, with power save, three
keys and a buzzer's clicks and chimes) and the dashboard's face block (`pages/device/face.tsx`); verified on paper-c6
with a camera on the glass (design face-f1 §13.1, §17, D20). Power save itself is untried on the board. The docs under `docs/spec` and
`docs/design` still cite `docs/research`, `docs/spikes` and `hosts/`, which are not in this repository (they stay in
the archived `fractonica/hardware`); the docs rewrite is stage 6.
