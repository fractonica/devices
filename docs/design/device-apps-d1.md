# DEVICE-APPS-1: apps that run on a device, and the first one, Slide Show

> Asked for by the owner on 2026-12-27: "a new generic app capability … App can be launched (also remotely) and closed. It can also run in
> background … Launch, Shutdown, Close … App has access to all device capabilities and can also communicate with other devices." And the
> first: "Slide Show … maps each image to a specific Nuclide phase. 308 photos, 4 photos per Helion".
> *Inferred* marks what was neither read in the code nor tried. What was built and tried is §7.

## 1. Two kinds of app

`fr app` (design apps-a2) is a program that runs **on a hub** and drives devices. This one runs **on the device**: in the hub's page, which is the
screen of a browser, of Fractonica Device and of Fractonica on a phone. So an app is written once and runs on all of them, and a phone needs
no new version for it. Boards have no page, so no app runs on one. In the ops and the CLI it is `device_app_*` and `fr device-app`.

## 2. The three functions

| | On the screen | Runs |
|---|---|---|
| **launch** | it comes to the front, started if it was not | yes |
| **close** | it leaves the screen | goes on in the background, if the app can (`background` in its manifest); else it is shut down |
| **shutdown** | it leaves the screen | ends, and lets go of everything but the files it keeps |

- **D1. The hub holds what should be**: which app is in front on which screen, and which run behind it (`FR_HOME/device-apps/state.json`). So it outlives a restart of
  either side.
- **D2. One in front a screen.** Launching another closes the one before.
- **D3. What the person does counts the same.** × on a phone closes the app, and the hub learns it.
- **D4. Something else on the screen.** For a time (`for_s`, a sound, a question over it): the app is there again after it. Without an end, the clock
  among it: the app is closed.
- **D5. In the background** it runs as long as the page does. Fractonica lets its page go when it leaves the screen, and a phone's system stops an app
  that is not in front. There the background is a promise to go on, not a running program; `fr device-app ls` says whether it is there.

## 3. What an app is

A manifest (`packages/protocol/src/device-apps.ts`: name, title, `background`, what it `uses`, its settings) and a module of the page
(`packages/device-page/src/apps/`) that answers `launch()`, `close()`, `shutdown()`. It is given:

| | |
|---|---|
| `el` | the whole screen |
| `core` | Fractonica time |
| `keep` | a store for files on the device (IndexedDB) |
| `hub` | its own routes on the hub, its settings |
| `command()` | a command to any device, its own among them: the vibration, the lamp, another board's motor |
| `say()`, `message()` | words to and from the same app on other devices |
| `event()` | the events its manifest names (`button.click`), from any device |

- **D6. Rights.** A page's key opens only what its screen shows, and that stays. `command` and events go through the hub, for an app whose manifest `uses` devices, while it
  runs there, and only for what a LAN client with the scope `devices` may send. Slide Show uses none, so nothing is opened by it.

## 4. How it gets there

Launch sends the screen the `show` it already has (`page`, with a number), so an app installed before this knows it. Under that number the hub answers
`{ what: 'app' }`, and the page runs it. All else the page asks: `GET /v1/node/apps?wait=` is held until something changed.

## 5. Slide Show

- **S1. The number of a photo is its phase.** 77 Helions × 4 = 308. Photo `n` belongs to Helion `⌈n/4⌉` of the Nuclide, and in it to the start, peak, node and valley in that
  order: 1–4 are Adam's.
- **S2. A phase is a quarter** of the Helion, `9ι` long, that begins at its point. Peak: from the peak to the node.
- **S3. In a quarter**: the photo for one Flavon, then a clock face for one μ (`13ν`, a fifth of a Flavon: the level under it; the Blink, the next *unit*, is too short to see a
  clock), and again. A quarter is 1125 μ, so it begins and ends with the photo. Everything is reckoned from the moment, nothing counted, so every
  device shows the same at the same time and one that starts late is right at once.
- **S4. The faces** are the screen saver's six, in turn. **Fades** last two Blinks.
- **S5. The file's number**: `holiday_1.jpg` … `holiday_308.jpg`, or `1_holiday.jpg`, `_1.jpg`, `1.jpg`; the folder's own way is the one most of its pictures follow. A folder
  that begins at 0 is counted from there. Where a number is missing its quarter shows the faces only, and the hub says which.
- **S6. Kept on the device.** All of them, the running one first, then those that come next. Shown from the device alone, so the hub may be away. What the folder has no
  more is deleted there.
- **S7. A photo is sent** as it is when a browser shows it and it is small; else as a JPEG of 2560 points at most, made once at the hub.
- **S8. One folder a hub**, for all its screens. It is chosen on APPS of the hub's page.

## 6. Not in this round

An app of the owner's own without building the page; starting an app by a flow or an alarm; the Mac app, which has no screen of the hub's (its browser has).

## 7. What was built and tried (2026-12-27)

All of §2 to §5, without a change of the wire or of the records schema; `REGISTRY_HASH` is `d4a3d37d67b5`.

- **Tried in Chrome** (`tools/apps-check.ts`, upright and lying, a private hub): Slide Show with 306 real photos and with 308 made-up ones: every phase its
  photo, all six faces, changes on time, close, launch, shutdown, a text over it, the hub restarted and the page loaded anew. The APPS page at two sizes.
- **Tried against a real hub process** (`packages/hub/test/device-apps.test.ts`): the ops and the routes, rights, a folder that goes away. `say`, `command` and
  events have no app yet that uses them: `say` and events are tested with a manifest of the test's own, `command` is only refused where it must be.
- **Not tried**: a phone, Safari, the lab hub. That a phone's app runs it without a new build is *inferred*: it is the same page, and
  `tools/widget-check.ts` (the page inside a made-up app) passes.
- The one-stroke glyphs of the Octant's face and the flower are drawn in the page: the core has neither yet.
- The face `sky` shows the Earth at its true size in the frame, as the phones' screen saver does.
