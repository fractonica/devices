# Apps

Background services and websites in Node.js that a Fractonica hub runs next to itself, on any machine: the Mac's hub
and a Linux board's (the UNO Q). An app reaches the network's devices through `@fractonica/sdk`. Design:
[docs/design/apps-a2.md](../docs/design/apps-a2.md) (apps on every hub, `fr app dev`) and
[docs/design/uno-q-services.md](../docs/design/uno-q-services.md) (the app host).

## The three commands

```bash
fr app new my-app --web          # a small working app in ./my-app (a worker without --web)
cd my-app
fr app dev                       # run it here, against this machine's hub; a saved file starts it again
fr app deploy                    # run it on this machine's hub as a service
fr --at uriel app deploy         # the same on another hub of the network: no tunnel (fr hub peers lists the hubs)
```

Nothing is built: an app is its folder. `fr app dev` and `fr app deploy` take the folder as an argument too
(`fr app dev apps/tap-race`).

## An app

A folder with a manifest, `fractonica.app.json`:

```json
{
  "name": "my-bot",
  "kind": "worker",
  "start": "node bot.mjs",
  "description": "what it does",
  "version": "0.1.0",
  "env": ["BOT_TOKEN"]
}
```

| Field | Meaning |
|---|---|
| `name` | 2–32 characters: lowercase letters, digits and `-`, starting with a letter |
| `kind` | `worker` (a background service) or `web` (it also serves HTTP on `PORT`) |
| `start` | The command that runs it, in its folder |
| `port` | `web` only, optional: the port to serve on. The default is the lowest free one from 8100 up |
| `env` | The names of the settings it needs. `fr app ls` lists the ones still missing |

Its program starts with `startApp()`, which reads what the hub gives it, connects, and stops it cleanly:

```js
import { startApp } from '@fractonica/sdk/app';

const app = await startApp();                 // { hub, name, version, port, dataDir, onStop(fn) }
const board = app.hub.devices.byAlias('uriel');
await board.raw.call('matrix', 'text', { x: 1, y: 0, text: 'Hi' });
```

**What it gets:**
- `@fractonica/sdk` is provided by the hub: import it without listing it.
- A `package.json` brings other dependencies: at a deploy the hub runs `npm ci --omit=dev`, or `npm install` without a
  lockfile. That needs the internet on that hub.
- The hub sets these variables, the same for a deployed app and under `fr app dev`. `startApp()` reads them; an app
  started without them (plain `node bot.mjs`) says to use `fr app dev` and exits.

| Variable | Value | In `startApp()`'s answer |
|---|---|---|
| `PORT` | `web` apps only: the port to serve on | `port` |
| `DATA_DIR` | Its own folder on the hub, kept across deploys; the only place it may write | `dataDir` |
| `FR_HUB_URL`, `FR_APP_TOKEN` | The hub's `/app` endpoint and its token | `hub`, connected |
| `FR_APP` | Its name | `name` |
| `NODE_ENV` | `production`; `development` under `fr app dev` | `dev` |

**The devices it sees** are the whole network's, whichever hub holds each board: a command goes to that hub, and its
events come back from it. A press's time from another hub is off by the delay between the hubs at that moment, so an
app that times presses (tap-race) is fairest on the hub that holds the buttons.

## Working on an app: `fr app dev`

```bash
fr app dev                       # in the app's folder
PANEL=off fr app dev             # a setting, from the shell
```

- The app runs in the terminal: its output is there, Ctrl-C ends it.
- It starts again when a file in the folder changes (not `node_modules`, `.git` or `data`). `--no-watch` runs it once.
- It uses the port and the `DATA_DIR` the deployed app has on this hub, so what you set up in dev is there after a
  deploy. For that reason a deployed copy on this hub is stopped while dev runs and started again when it ends. If dev
  is killed outright, `fr app start <name>` brings the deployed copy back.
- It runs on this machine with this machine's hub. To try the app on another hub, deploy it there.

## Running an app: the other commands

On this machine's hub; `fr --at <hub>` before the command runs any of them on another hub of the network:

```bash
fr app deploy apps/hello-web                   # pack, upload, npm install, start, check
fr app deploy apps/hello-web --follow          # then stay and print its log
fr app ls                                      # state, what runs it, memory, restarts, port and URL, settings by name
fr app logs hello-web --lines 200
fr app logs hello-web --follow                 # new lines as they come
fr app env my-bot --set BOT_TOKEN=… --unset OLD
fr app restart|stop|start my-bot
fr app rm my-bot [--purge]                     # --purge also deletes DATA_DIR and the settings
```

**Deploys:**
- A deploy keeps the previous release.
- If the new one does not stay running for 4 s, the deploy rolls back to the previous release and fails with its last
  log lines.
- Both hubs must run the same version of this checkout: a deploy says so when they do not.

**Settings:**
- They live in a file on the hub only its user reads (root on a board), never in the hub's database.
- No answer ever returns their values.
- An app restarts when its settings change.

## What runs an app

The same manifest, variables, folders (`FR_HOME/apps/<name>`) and commands on every hub. What starts and stops the app
differs, and `fr app ls` says which (`runner`):

| | `systemd` (a board: the UNO Q, the Pi) | `hub` (a Mac, a machine without systemd) |
|---|---|---|
| The app is | a unit, `fr-app-<name>.service` | a process the hub starts |
| Starts with | the board | the hub (`fr hub start`) |
| When the hub restarts | it keeps running and reconnects | it stops and starts with the hub |
| When it exits | started again after 3 s | the same |
| Its log | the journal | `FR_HOME/apps/<name>/log/`, 1 MB a file, 3 kept |
| What it may touch | its `DATA_DIR` only | **anything the hub's user may: there is no sandbox** |

**Where apps show up on the UNO Q:**
- The display's SERVICES page, where a button press opens Logs, Restart, Stop, Start and Remove (`fr app rm`, keeping
  the data).
- `http://<board>/`, which links each website.

**MCP:** the same operations are tools for agents (`app_list`, `app_logs`, `app_env`, …). `fr app dev` and
`fr app new` are for a terminal.

## Examples

| App | What it shows |
|---|---|
| [hello-web](hello-web) | A page and a JSON API listing the hub's devices, live |
| [matrix-clock](matrix-clock) | A worker driving a device: the time on the UNO Q's LED matrix. `TZ` sets the time zone |
| [tap-race](tap-race) | Who pressed first after the signal: players are devices with a button, a client arms and says go, and only the winner's device lights and sounds. A WebSocket API for any client, a test page, and the UNO Q's panel |
