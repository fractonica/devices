# APPS-2: one way to make, run and deploy an app, on any hub

> **As built (2026-12-01): approved "Yes, build it" the same day, built and checked here (§10); the Mac's hub runs it
> since the same day, the board does not yet; nothing committed.** It changes the app host of UNOQ-2
> ([uno-q-services.md](uno-q-services.md)) so the Mac's hub runs apps too, and adds a development command. Anything
> marked *inferred* was not read in code or tried.

## 1. What the owner asked for (2026-12-01)

- "I don't like that mac cannot run an app."
- "It should be more streamlined and easy to setup, currently it requires too many extra steps to develop, build and
  deploy an app."
- "I want to be able to seamlessly test it both in mac hub and uno-q hub."

## 2. What there is today (read in the code, 2026-12-01)

**Why the Mac cannot run an app.** The app host (`packages/hub/src/app-host`) is written for systemd alone: each app is
a unit, `fr-app-<name>.service`, its log is the journal, its state comes from `systemctl show`. Every `app_*` op starts
with `requireSystemd()`, which answers `ENV_MISSING` on macOS. Nothing else in the host needs Linux: the unpacking,
`npm ci`, the releases, the settings file and the rollback are plain Node.

**The steps today, for tap-race.**

| To | Steps |
|---|---|
| Run it on the Mac | 1. `fr codegen client --out <tmp>`, only to get the `/app` token. 2. Export `FR_APP_TOKEN` from the file it wrote. 3. Know the hub's URL (`ws://127.0.0.1:7420/app`). 4. Start it with `node --conditions=@fractonica/source server.mjs`, from inside the checkout so `@fractonica/sdk` resolves. Each app carries its own fallbacks for `PORT` and `DATA_DIR`, and a README paragraph for all this. Nothing restarts it on a change |
| Put it on the board | 1. In the hosts checkout, `make hub-tunnel`, left running. 2. `FR_HUB=http://127.0.0.1:7520 fr app deploy apps/tap-race` |
| See it run | `fr app logs <name>`, again and again: there is no follow |
| Use the panel from the Mac | An SSH forward of port 7530 by hand, or `PANEL=off` |

**Three things that are already easier than the docs say.**
- **No tunnel is needed for app commands.** The two hubs are linked (MULTI-HUB-2), and app ops are `target: hub`, so
  `fr --at uriel app ls` answers from the Mac with no tunnel (tried today; it lists hello-web and matrix-clock). A
  deploy that way has not been tried: its chunks are over 256 KB, so the link carries them as data frames
  (`peers/calls.ts`).
- **An app sees the whole network, not only its own hub's boards.** Since step 2.4, `/app` lists a board that another
  hub holds (marked `hub`), sends its commands there (`commandAnywhere`) and gets its events relayed
  (`subscribeFleet`), with the press's time moved to this hub's clock. The manual's §13.2 ("each hub keeps its own
  apps", "an event works only at the hub the board is on") is older than that. Not tried with an app. The moved time
  is off by the link's delay at that moment, so a timing app such as tap-race is fairest at the hub that holds the
  buttons.
- **Nothing is built.** An app is its folder; the hub runs `npm ci` only when there is a `package.json`.

**What is only on the board.**
- The front panel (`127.0.0.1:7530`, APPS-1).
- `qonu-dash`'s SERVICES page and `qonu-web`'s landing page, which read the `fr-app-*` units and `apps.json`.

**Out of date:** the manual's §16 describes web apps in `web/<name>`, a folder that no longer exists.

## 3. Decisions (proposed)

**D1. Every hub runs apps: one app host, two runners.**
- The app host keeps everything it does today (upload, unpack, `npm ci`, releases, settings, the check and the
  rollback) and asks a **runner** for six things: start, stop, restart, state, log lines, remove.
- **The systemd runner** is today's code, unchanged, used where systemd is (the UNO Q, the Pi). The SERVICES page and
  `qonu-web` keep working as they are.
- **The hub runner** is new, used everywhere else (the Mac, a Linux PC without systemd). The hub starts each enabled
  app as its own child process and looks after it.
- The manifest, the variables an app gets, the folders under `FR_HOME/apps/<name>` and every `fr app` command are the
  same on both. `fr app ls` says which runner an app has.

| | systemd runner (the board) | hub runner (the Mac) |
|---|---|---|
| Starts with | the board | the hub (`fr hub start`) |
| When the hub restarts | the app keeps running and reconnects | the app stops and starts with it |
| When the app exits | started again after 3 s | the same |
| Its log | the journal | `FR_HOME/apps/<name>/log/`, 1 MB a file, 3 kept |
| What it may touch | its `DATA_DIR` only (`ProtectSystem=strict`) | **anything the hub's user may**: no sandbox |
| Memory in `fr app ls` | the unit's | the process's (`ps`) |

- If the hub dies without stopping its apps, they stay running. The next hub finds each by its saved pid and start
  time and stops it before starting a new one, so a port is never taken twice.
- Not chosen: launchd agents on the Mac (apps would outlive the hub, which they cannot use anyway, and it is a third
  code path), and the hub runner on the board too (one code path, but the board would lose the sandbox, apps that
  survive a hub push, and the SERVICES page).

**D2. `fr app dev`: one command to work on an app.**

```bash
cd apps/tap-race
fr app dev                 # or: fr app dev apps/tap-race
```

- It runs the manifest's `start` in the folder as a child of the terminal: its output is there, Ctrl-C ends it.
- The hub gives it the variables a deployed app gets (`FR_HUB_URL`, `FR_APP_TOKEN`, `PORT`, `DATA_DIR`, `FR_APP`,
  `NODE_OPTIONS`), with `NODE_ENV=development`. No token to fetch, no URL to know, no flag to remember. The token is
  never printed.
- Variables set in the shell pass through, so a setting is `PANEL=off fr app dev`.
- It starts the app again when a file in the folder changes (not `node_modules`, `.git` or `data`).
- `PORT` and `DATA_DIR` are the ones the deployed app has on this hub, so the players chosen in dev are there after a
  deploy. For that reason, if the app is deployed and running on this hub, dev stops it first and starts it again
  when dev ends. If dev is killed hard, `fr app start <name>` brings it back.
- It works with the hub on this machine. With `--at <hub>` it is refused and names `fr --at <hub> app deploy`.
- An app folder outside the checkout gets `node_modules/@fractonica/sdk` linked, as a deploy does.

**D3. Deploy to either hub with the same command, and no tunnel.**

```bash
fr app deploy apps/tap-race                 # this hub (the Mac's)
fr --at uriel app deploy apps/tap-race      # the board's, through the hub link
```

- The first works because of D1. The second is today's code; this round tries it and fixes what it finds.
- `--follow` stays after the deploy and prints the app's log until Ctrl-C.
- Both hubs must run the same checkout, as now: the deploy says so by name when they do not.

**D4. `fr app logs <name> --follow`** prints new lines as they come, on either runner and through `--at`.

**D5. `startApp()` in the SDK: the part every app repeats.**

```js
import { startApp } from '@fractonica/sdk/app';
const app = await startApp();   // { hub, name, version, port, dataDir, onStop(fn) }
```

- It reads the hub's variables, connects, logs link trouble, and closes on SIGTERM and SIGINT.
- Run without the variables (plain `node server.mjs`), it stops with one line: "run it with fr app dev".
- hello-web, matrix-clock and tap-race move to it. Their own fallbacks for `PORT` and `DATA_DIR` go, with tap-race's
  `data/` folder in the source tree and its `.gitignore`.
- `connect()` stays for a client that is not a hub app.

**D6. `fr app new <name> [--web]`** writes a small working app: the manifest, a `server.mjs` on `startApp()`, a README
and one test. Optional: say if it is not wanted.

**D7. The docs say one thing.**
- `apps/README.md`: make (`fr app new`), work on it (`fr app dev`), deploy (`fr app deploy`, `--at`), on any hub.
- The manual's §16 is rewritten for these apps, and §13.2's lines about apps and events are corrected.
- tap-race's README loses "Running it by hand"; `plugin/AGENTS.md` gets the three commands.

**D8. Not in this round.**
- **The board's panel from an app on the Mac.** The clean way is for the hub that has a panel to pass it on over the
  hub link, so `127.0.0.1:7530` answers on every hub of the network and an app needs no setting. It is a round of its
  own (Q2). Until then, an app run on the Mac reaches the panel through the SSH forward, or runs with `PANEL=off`.
- An apps page in the dashboard.
- A sandbox for apps on the Mac.

## 4. The steps after

| To | Steps |
|---|---|
| Start a new app | `fr app new my-app` |
| Work on it | `fr app dev` |
| Run it on the Mac's hub as a service | `fr app deploy` |
| Run it on the board | `fr --at uriel app deploy` |
| Watch it | `fr app logs my-app --follow`, with `--at uriel` for the board |

## 5. What changes in the protocol

- **Two new ops**, both `target: hub`:
  - `app_dev_env {name, kind, port?}`: the variables for a dev run. Its answer carries the `/app` token, so over MCP
    that field is replaced by a note, as `client_generate`'s `token.ts` is. `fr app dev` is hand-written and never
    prints it.
  - `app_logs_wait {name, after?, wait_s}`: the lines after a cursor, waiting for new ones.
- **`AppView`** gains `runner` (`systemd` or `hub`); `unit` becomes null on the hub runner. Nothing in hosts reads
  `app_list` (`qonu-dash` and `qonu-web` read the units and `apps.json`).
- No existing op's input changes. The summaries that say "a hub without systemd answers ENV_MISSING" are reworded.
- `REGISTRY_HASH` moves, so both hubs need the new code (§8). No firmware change, no change in hosts.

## 6. Risks

- **Two runners can drift**: an app that works on the Mac and not on the board. Everything but the six runner calls is
  shared, and one set of tests runs against both.
- **No sandbox on the Mac.** A deployed app there has the owner's rights. It is the owner's code on the owner's
  machine, and the README says it plainly.
- **A web app on the Mac listens on the LAN**, and macOS may ask once to allow incoming connections for `node`
  (*inferred*).
- **`npm ci` on the Mac** uses the Mac's npm and its registry settings; on the board it needs the internet, as now.
- **A deploy through the link is untried.** If the link's data frames turn out wrong for uploads, the fix is in
  `peers/calls.ts`, which already carries larger bodies for other ops (*inferred* to work).

## 7. Tasks

1. `packages/hub/src/app-host`: the runner interface; `runner-systemd.ts` (today's code, moved); `runner-hub.ts`
   (child processes, restart, log files, the leftover check); the hub starts enabled apps and stops them when it
   stops; `requireSystemd()` goes.
2. `packages/protocol`: the two ops, `AppView.runner`, the reworded summaries, the targets test; the MCP mask.
3. `packages/cli`: `fr app dev`, `fr app logs --follow`, `fr app deploy --follow`, `fr app new`.
4. `packages/sdk`: `startApp()` and its test.
5. `apps/`: the three apps on `startApp()`; tap-race's tests still pass.
6. Docs: `apps/README.md`, the manual's §13.2 and §16, tap-race's README, `plugin/AGENTS.md`, "As built" here.

## 8. Checks and rollout

**Checked here, before anything is said to work:**
- `pnpm typecheck`, `pnpm fr gen --check`, the hub, protocol, cli and sdk suites.
- The hub runner with real processes on a private hub (random port, its own `FR_HOME`): deploy, the 4 s check, a
  failing release rolled back, a crash restarted, settings, stop and start, remove, apps back after a hub restart, a
  leftover from a killed hub stopped.
- The systemd runner with systemd faked, as today's tests.
- `fr app dev` against a private hub: the variables reach the app, a file change restarts it, the deployed copy is
  stopped and started again, the token is in no output.
- Two private hubs linked: `fr --at <other> app deploy` and `app logs --follow`.
- tap-race: its 44 unit tests, and one round with a fake board through `fr app dev` and through a deploy.

**Needs the owner:**
1. Restart the Mac's hub on the new code (your go-ahead). Then `fr app deploy apps/tap-race` and `fr app dev` there.
2. `make hub-push` for uriel (you run it). Then `fr --at uriel app deploy apps/tap-race`.

**Not checked until then:** the real Mac hub, the board, real buttons.

## 9. Questions for the owner

- **Q1.** Approve the model: the hub runs apps itself on the Mac, systemd stays on the board, `fr app dev` for
  development?
- **Q2.** The board's panel from an app on the Mac (D8): its own round after this one, or part of this one?
- **Q3.** You said the UNO Q hub "has way too many errors to build it". Which command was it, and what did it print?
  Nobody has seen those errors, and they may be something this round should fix.
- **Q4.** `fr app new` (D6): wanted?

## 10. As built (2026-12-01)

**Where it is.**
- `packages/hub/src/app-host`: `runner.ts` (the interface and the choice), `runner-systemd.ts` (the unit code, moved
  unchanged, plus the journal followed by its cursor), `runner-hub.ts` (the hub's own child processes), `host.ts` and
  `ops.ts` (shared, with `requireSystemd()` gone). `main.ts` stops hub-run apps when the hub stops.
- `packages/protocol/src/ops/app-host.ts`: `app_dev_env`, `app_logs_wait`, `AppView.runner`, `unit` nullable.
  `REGISTRY_HASH` is `534060f1fbfe` (it was `e50fc03cf302`).
- `packages/cli/src`: `app-dev.ts` (`fr app dev`, `fr app logs --follow`), `app-new.ts` (`fr app new`), `app-deploy.ts`
  (`--follow`, any hub); `mcp.ts` hides the dev token.
- `packages/sdk/src/app.ts`: `startApp()`, `appEnv()`, exported as `@fractonica/sdk/app`.
- `apps/`: hello-web, matrix-clock and tap-race start with `startApp()`.
- Docs: `apps/README.md`, the manual's §13.2 and §16, tap-race's README, `plugin/AGENTS.md`, `AGENTS.md`.

**Changes from the text above.**
- **D1, the choice of runner:** systemd where it is, else the hub; `FR_APP_RUNNER=hub` or `systemd` names one.
- **D1, what a hub-run app is started with:** its own variables, plus `PATH` (the hub's own Node first), `HOME`, the
  locale, `TZ` and `TMPDIR`. The rest of the hub's environment does not reach it.
- **D1, a hub stop** gives each app 2 s after SIGTERM, then SIGKILL, inside the hub's own 5 s. `app_stop` gives 5 s.
- **D1, a stop reaches what the app started:** each app leads its own process group, as a unit has its cgroup.
- **D2:** an app that exits by itself under `fr app dev` is not started again until the next change, so a crash does
  not loop. `--no-watch` runs it once.
- **D3:** `--follow` on a deploy prints the app's last 20 lines, then the new ones.
- **D4:** `fr app logs` is hand-written (`--lines`, `--follow`); `app_logs_wait` also has `fr app logs-wait` for
  scripts. A follow gives at most 2,000 lines a call: the latest, when more came.
- **D5:** started without the hub's variables, `startApp()` prints its one line and exits with code 78.
- **D5, tap-race's old `data/` folder and its `.gitignore` are still there.** The folder holds the players from the
  runs by hand; the app no longer reads it. To keep them: copy `apps/tap-race/data/tap-race.json` into
  `FR_HOME/apps/tap-race/data/` before the first run.
- **§5:** op summaries are not part of `REGISTRY_HASH`; the two new ops are what moved it.
- **A web app's URL on a Mac** is en0's address (wlan0's on a board).

**Checked here** (macOS, private hubs on random ports with their own `FR_HOME`; never the hub on 7420):
- `pnpm typecheck`; `pnpm fr gen --check`: 0 stale.
- **The hub runner on real processes, 11 of 11** (`packages/hub/test/app-runner-hub.test.ts`): a deploy with the
  hub's variables and nothing else of the hub's; an app started again after it exits, counted; a release that does
  not stay up rolled back; settings applied by a restart and never returned; a stop that reaches the app's own child
  process; SIGKILL for an app that ignores SIGTERM; the log followed by its cursor; `app_dev_env`; the apps stopped
  with the hub and the enabled ones started with the next; an app left running by a hub killed outright stopped
  before it is started again; remove and purge.
- **The systemd runner with systemd faked, 7 of 7** (`app-host.test.ts`): as before, plus `runner`, `app_dev_env`
  and the journal cursor's parser.
- **Through the real CLI and private hubs, 9 of 9** (`packages/cli/test/app-dev.test.ts`): `fr app new` (its own
  test passes), `fr app deploy`, `fr app logs --follow`, `fr app dev` (the variables, a setting from the shell, a
  restart on a save, a crash waiting for the next save, the deployed copy stopped and started again, the token in no
  output, exit 0 on Ctrl-C), the app stopping and starting with the hub, and on two linked hubs
  `fr --at hub-b app deploy` with a 700 KB folder (the upload crosses the link as data frames), `app ls`, `app stop`
  and `app logs --follow` through the link.
- **`startApp()`, 4 of 4** (`packages/sdk/test/app.test.ts`), run as its own process against a scripted `/app`.
- **tap-race:** its 44 unit tests; and on a scratch hub with simulated pads (`tools/dash-dev.ts`), 20 of 20: a round
  under `fr app dev` won by the pad that pressed, then `fr app deploy` on the same hub with the players chosen in dev
  still there, and a round won under the deployed app.
- **The whole suites, run twice:** hub 1,899 of 1,901 both times, the rest 1,488 and then 1,489 of 1,490. No failure
  is in a file this change touches, and each is explained:
  - the T2-FLOOD dry run (first run): this Mac's `fr_fleet` was older than a firmware source of an earlier commit. It
    passes since `node tools/host-test.mjs --fleet`;
  - `display_text` with Chrome and `fr time --watch` (first run), the T-HIL virtual fixture and the slow-link event
    flood (second run): each passes when run alone, so they fail under the load of a whole suite;
  - `fr serial idf` (both runs): alone it passes two runs in three (its lease is renewed when the fake `idf.py` takes
    over 3 s).

**On the Mac's own hub** (restarted on this code 2026-12-01 with the owner's go-ahead: registry `534060f1fbfe`, the
link to uriel up, uriel still on the registry before, so the two pass no op to each other until its `make hub-push`):
- `fr app dev apps/tap-race` with `PANEL=off`: it started on port 8310, answered `/v1/info`, and ended with exit 0 on
  Ctrl-C, the token in no output.
- Its device list held the boards uriel's hub has (two online ones with a button among them), so an app on one hub
  does see the other hub's boards. No press and no command was tried across the hubs.
- Not tried there: a deploy (it would leave an app running on the owner's hub), a round with real buttons.

**Not checked:**
- The board (it needs `make hub-push`).
- The systemd runner's follow against a real journal: only the parser of `journalctl --show-cursor`'s output is
  tested, with output written by hand.
- A deploy through the link between the two real hubs, over Wi-Fi.
- An app with a `package.json` on the Mac (`npm ci` there).
- A press or a command for a board on the other hub, from an app (§2 reads it in the code; only the device list was
  seen, above).
- Linux without systemd.

**Rollout, with the owner** (both in one sitting: between the two steps the hubs do not pass ops to each other,
because their registries differ):
1. The Mac's hub: `fr hub restart` (**done 2026-12-01**). Then `fr app dev apps/tap-race`, and
   `fr app deploy apps/tap-race`.
2. The board: in the hosts checkout, `make hub-push` (the board's two apps keep running through it). Then
   `fr --at uriel app deploy apps/tap-race`.
