# DEVICE-APPS-2: settings, several apps of a kind, Reader, Clock, Mixer

Continues [device-apps-d1.md](device-apps-d1.md). The owner's request of 2026-12-27: settings as a generic thing; an app that shows texts from a JSON file,
a CSV file or a folder; the clock out of Slide Show and an app of its own; an app that mixes others and says how much air time each has.

One idea carries all three content apps: **show what belongs to this phase of the Nuclide**. Slide Show shows a photo, Reader a text, Clock a face. *When*
something is on the screen is the Mixer's matter alone.

## 1. Kinds and apps

- **K1. A kind is a program, an app is one of a kind** with a name and settings of its own. Every kind has one from the start, called as the kind is (`reader`). More are
  made on APPS or by `fr device-app make reader "Night poems"`, which answers `night-poems`. What was set before this round stays: the first Slide Show has the name it had.
- **K2. The first of a kind stays**; one a Mixer shows is not removed before it is out of the program.

## 2. Settings

- **G1. Declared, not programmed.** A kind lists its settings in `packages/protocol/src/device-apps.ts`. A new option is one line there: the hub checks it, APPS draws its
  field, `fr device-app set` sets it, and the module reads `host.set.<name>`.
- **G2. Always a text, in one written form**: `1λ`, `#ffcc00`, `ring,sky`. Kinds of setting: `path`, `span` (a time), `number`, `choice`, `many`, `color`, `text`, `program`.
- **G3. Nothing set means as from the start**, so a better default reaches everybody who chose nothing.
- **G4. A change reaches the running app at once**, without starting it anew.
- **G5. A path never goes to a device.** It hears only whether there is one.

## 3. Reader

- **R1. JSON**: a list of texts, a list of things with fields, lists under names, at any depth. **JSON Lines** too.
- **R2. CSV**: separated by `,` `;` tab or `|`, with or without a line of names, quotes with anything in them.
- **R3. Which field is the text** is found by its name (`text`, `quote`, …), else it is the one with the most letters; `author`, `source` and the like stand small under it. `fields` says it
  instead: `quote,author`.
- **R4. Text and Markdown**: a file chosen itself is divided at rules (`---`), else at empty lines, else at lines; in a folder each file is one text. `divide` says it instead.
- **R5. A long text** becomes several at `length` letters, cut between paragraphs, sentences or words.
- **R6. A text's place is its phase.** Text `k` belongs to phase `k` of the Nuclide's 308. With fewer they come round again, with more a phase has several: they change every `change`, or in a
  Mixer with each turn. As with the photos nothing is counted: all devices show the same.
- **R7. Kept on the device**, as the photos are.

## 4. Clock

- **C1.** The six standby faces; `faces` chooses among them, `change` how long each is there. In a Mixer each turn brings the next.

## 5. Mixer

- **M1. A program is lines**: an app, its time, and which Helions and phases it is in. `slide-show 1λ; clock 1μ` is Slide Show as it was in the first round, and the program from the start.
- **M2. In turns or once.** Those *in turns* go round for the whole phase. One that is *once* has its time at the start of the phase, before them.
- **M3. Phases** are the quarters of a Helion: ascent (start to peak), peak (to the node), descent (to the valley), valley (to the end).
- **M4. Every N-th Helion**, counted in the Nuclide from its first; `from` chooses which of the N.
- **M5. Each phase begins the round anew**, so it begins with the first line, and the photo changes at the point.
- **M6. Reckoned from the moment**, as everything here. **Air time** in per cent of a Nuclide is reckoned by the same code and stands beside each line on APPS.
- **M7. An app that has nothing to show** (no photo for this phase, no file chosen) gives its turn to the next that has; if none has, the one that is due says why. In a phase no line is for, the screen is dark.
- **M8. Its apps run on the device while it does**, prepare themselves (photos, texts), and are not launched by themselves. A Mixer shows no Mixer.

## 6. The hub's pages (round 3, 2026-12-27)

- **P1. An app is a page.** APPS is a grid of icons; `#/apps/<app>` holds all of one app: what it shows, where it runs, its settings. A new app opens its page.
- **P2. What runs belongs to the device.** `#/devices/<device>/apps` says what runs on it and starts, closes and shuts down. An app's page only lists its devices, each a link there.
- **P3. An app a Mixer shows** counts as running there: "in Mixer, on the screen".
- **P4. The tab is there only for a device whose screen is a page**; `apps` is a word no instrument may be called.
- **P5. An app with nothing chosen** leads from a device to its own page instead of launching.
- Tried at 1280 and 390 wide (`tools/apps-check.ts --dash`), `packages/dashboard/test/device-apps.test.ts`.

## 7. What was built and tried (2026-12-27)

All of the above. `REGISTRY_HASH` is `ae95feeb3e5e` (two new ops, `device_app_make` and `device_app_remove`); the wire and the records schema are as they were.

- **Tried in Chrome** (`tools/apps-check.ts`, 390x844 and 1180x820, a private hub, 308 made-up photos and 700 texts): the Mixer as Slide Show was, a program changed while
  it runs, each app by itself, settings that change it at once, close, launch, shutdown, the hub gone and the page loaded anew; on APPS the program edited and saved, a
  colour typed, an app made and removed.
- **Tests**: the schedule against the core's units over two Nuclides (`packages/device-page/test/apps-plan.test.ts`), files as people have them
  (`packages/hub/test/device-apps-texts.test.ts`), a real hub process (`device-apps.test.ts`).
- **Tried on the tablet** (Huawei, Android 7, its app's web view): the Mixer with 308 photos. A launch right after the app started was lost there: mended, `test/apps-runtime.test.ts`.
- **Not tried**: an iPhone, Safari; a Reader with a file of the owner's.
- `FR_WEB_DIST` is new: a private hub serves a build from there, so trying one does not change what the lab hub's devices load.
- Readings to confirm: ascent, peak, descent, valley as the quarters of M3; "every X Helions" counted from the Nuclide's first.
