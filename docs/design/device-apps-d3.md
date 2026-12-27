# DEVICE-APPS-3: periods and the wake schedule

Continues [device-apps-d2.md](device-apps-d2.md). The owner's request of 2026-12-27: choose which period marks a transition in Slide Show and Reader, and have the number of
photos follow from it; and a **wake schedule** for any app: from the background it comes to the front at chosen periods, for a time or until it is dismissed.

Both are the same thing written the same way: **the moments of a unit** (`packages/protocol/src/device-apps-marks.ts`).

## 1. Moments

    helion ascent peak descent valley     all four of each Helion: 308 in a Nuclide (from the start)
    helion peak                           77
    helion peak valley                    154
    nuclide peak                          13, counted in a Delta
    helion peak every 3 from 2            the 2nd, 5th, 8th ... Helion's
    helion valley at 35                   the 35th Helion's alone
    preon in nuclide                      each Preon, 2772

- **T1. A unit** from the Nuclide down to the Flavon, **its moments** (ascent: where it begins; peak; descent: its Node; valley), **which of them** (each, every N-th, or only these
  numbers) and **the round** they are counted in. After a round the first comes again.
- **T2. Units shorter than a sub-Helion have only their beginning**: a quarter of them is no whole number of Blinks.
- **T3. Counted from 1**, as a photo's number is. The 35th Helion is the one a clock shows as 34η; the page says so beside the field.
- **T4. Reckoned in Blinks without the core**, so page, hub and dashboard read the same; `packages/device-page/test/apps-marks.test.ts` holds it to the core.
- **T5.** At most 9999 in a round.

## 2. The period of Slide Show and Reader

- **Q1. The setting `period`.** From the start it is each phase of each Helion, so nothing changes for what was set up before.
- **Q2. How many it needs is how many there are in a round**; the page says it while one chooses, with what the first few numbers are. Photo `n` belongs to the `n`-th. Photos with greater
  numbers are ignored, and said to be.
- **Q3. A photo stays until the next moment**, also over a round's end: before the first moment of a Nuclide the last one's photo is there.
- **Q4. In a Mixer** the Mixer says who is on the screen, the period says which photo. One that changes in the middle of a phase changes within its turn.
- **Q5. Reader**: with more texts than moments one has several, which change every `change` or with each turn.

## 3. The wake schedule

    helion peak for 5λ; helion valley at 35; nuclide peak for 1ι

- **W1. A setting of every kind, `wake`**: lines of moments, each with `for` a time, or without: until it is closed. At most 24.
- **W2. It wakes only where it runs in the background.** It is never started on a device where nobody launched it, and one that is in front already is left alone.
- **W3. The hub does it** (`packages/hub/src/device-apps/wake.ts`): a phone that shows its own clock has no page there that could. Without the hub nothing wakes.
- **W4. After its time, or when somebody closes it, what was in front before comes back**: the app it took the place of, else the device's own clock. A text or a picture that lay there to stay does not.
- **W5. The later moment has the screen.** One woken by an earlier moment comes back for what is left of its time. Of two at the same moment, one comes after the other if there is time left.
- **W6. Closed is closed until the next moment.** A schedule that is set begins with its next moment.
- **W7. A device that was away** gets what is left of the time; a line without a time still comes within a Preon of its moment. A screen that says no is not asked again for that moment.
- **W8.** What runs on a device says when it wakes and how long a woken one stays (`wakes`, `woken`, `until` of `device_app_list`).

## 4. A program that is opened again

- **O1. What is in front on a device is there again when its program is opened anew.** A phone's app that was closed shows its own clock and has no page that could ask, so the hub launches the
  app once more when the device is back (`packages/hub/src/device-apps/resume.ts`): after 1.5 s, and twice more if it did not come up.
- **O2. One that was only out of reach is left alone**: it still says it shows the page. So is one that shows something else, and an app that was closed stays closed.
- **O3.** A browser's page asks by itself, as before.
- Tried with a real hub and a screen of the test's (`device-apps.test.ts`).

## 5. What was built and tried (2026-12-27)

All of the above. Two new kinds of setting, `marks` and `wake`; no new op, so `REGISTRY_HASH` stays `ae95feeb3e5e`. Both are edited as a draft with Save: a period half chosen would make
devices drop photos and fetch them again.

- **Tests**: moments against the core (`apps-marks.test.ts`), waking with a clock of the test's (`packages/hub/test/device-apps-wake.test.ts`), once with a real hub and a screen
  (`device-apps.test.ts`).
- **Tried in Chrome** on a private hub (`tools/apps-check.ts --dash`): 77 photos at the peaks, sub-Helions inside a Mixer's turn, an app that wakes for a sub-Flavon and goes, both editors at 1280 and 390.
- **Not tried**: a phone or a tablet waking.
- **Readings to confirm**: a period begins at its moment (a photo for "Peak" is there from one peak to the next); "the 35th" counted from 1.
