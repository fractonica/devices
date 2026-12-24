# WEB-1: a web page that is a device

> **Stage A approved by the owner and built, both on 2026-12-23** ("lets build stage A"): §7 says what is built and where it
> differs from this plan, §8 what was tried. **Stage B asked for and built the same day** ("Lets work on https"), with the
> owner's choice in §2: **1, the hub's own certificate**. §9 and §10 say what is built and what was tried. **Stage C is not
> approved**; its "pages that talk back" moved into [ASK-1](ask-a1.md). Asked for the same day: "lets implement web device - simple web
> app that has fractonica core that makes it possible to turn it into a device with audio, camera, input capabilities and
> also ability to output anything to the screen (sounds as well). Basically a generic device that works in the browser".
> It stands on [UNIFY-1 stage 3](unify-u1-stage3.md) (a program as a device), [PHONE-1](phone-p1.md) (streams, windows,
> switches) and the PAIR button of [WATCH-1](watch-w1.md) §8. *Inferred* marks what was neither read in the code nor tried.

## 1. What you get

1. DEVICES › PAIR › **A BROWSER**. Scan the QR code with any phone or tablet, or open the address on a laptop. The page
   opens, pairs by itself, and asks for one press: **START**.
2. It is now a device in your fleet, `web-1` or the name you give it. It shows the Fractonica clock until something else is
   sent to it.
3. From the hub, the app, a flow or a script you can:
   - **show anything**: a text, a picture, a film, a camera of another board live, or a whole web page of your own;
   - **play anything**: a tone, a sound file, speech you recorded;
   - **see and hear** through its camera and microphone, in a window or in the iPhone app, and capture from them;
   - **use it as an input**: the screen as a button, touch, a keyboard, and the buttons of a page you made yourself.
4. An old tablet on the wall becomes a display with a button. A laptop becomes a camera. No app to install.

```
 ┌ web-1 ───────────────── ◦ LIVE cam · STOP ┐     fr screen web-1 text "Dinner"
 │                                           │     fr screen web-1 image porch.jpg
 │                                           │     fr screen web-1 page panel.html
 │            whatever you send              │     fr screen web-1 view cam-esp32-2/cam
 │            (the clock, until then)        │     fr audio play web-1 bell.wav
 │                                           │     fr view web-1 cam
 │                                           │
 └───────────────────────────────────────────┘
```

## 2. The one hard fact: browsers and cameras

A browser gives the camera and the microphone only to a page it calls **secure**: `https`, or an address on the same
computer (`127.0.0.1`). Your hub speaks plain `http` on the network. So a page from the hub would have no camera on any
computer but the hub's own. Tried today, on this Mac, with a made-up camera (never the real one):

| Page | Screen, sound, touch, socket to the hub | Camera, microphone, "keep the screen on", motion |
|---|---|---|
| `http://127.0.0.1`, on the hub's own computer | yes | **yes** |
| `http://` over the network, Chrome 159 | yes | **no** |
| `https://` with the hub's own certificate, Chrome: a warning, accepted once | yes | **yes** |
| the same in iPhone Safari 27.3 (simulator), certificate **installed** first | yes | **yes** (offered; a simulator has no camera) |
| the same in iPhone Safari, certificate not installed | a warning page | others report that accepting it is not enough: [no camera](https://github.com/nibor1896/Crow/issues/290), [no socket](https://bugs.webkit.org/show_bug.cgi?id=145819). *Not tried* |

In Chrome the page turned a 1280 × 720 camera into about 29 JPEG pictures a second, 4 to 5 ms each, and gave the
microphone at 16,000 samples a second. The picture was a simple one, so real ones take longer.

**A page on fractonica.com cannot do it instead.** It is secure, but then the browser stops it from talking to a plain
`http` hub at home: Safari always, Chrome [with exceptions behind a question](https://developer.chrome.com/blog/local-network-access).

### Your choice: how the hub gets `https`

**Chosen by the owner on 2026-12-23: 1.**

| | What you do | Good | Bad |
|---|---|---|---|
| **1. The hub's own certificate** (recommended) | Computers, Android: accept a warning (Chrome asks again after about a week, *inferred*; installing it ends that). iPhone, iPad: install it once in Settings | Works without internet. Nothing leaves your home. Later the iOS app can use it too, and its traffic is encrypted at last | The warning looks alarming. On an iPhone it is a few taps |
| 2. A real certificate for a name under fractonica.com | Set up once: a key to the domain's DNS on the hub | No warning anywhere | Needs the internet to find the name. Your hub's home address stands in public DNS. A key to your domain lies on the hub. Must be renewed all the time |
| 3. None for now | Nothing | Least to build | Camera and microphone only in the browser on the hub's own computer. Everything else works everywhere |

Why 1: your iPhone already has the app for this. The web device is mostly for the other things: laptops, tablets, a
screen on the wall. There it costs a click or two. And 2 stays open for later: nothing for it is built. How both could work side by side, and how the
warnings went away without it: [HTTPS-1](https-h1.md), its stage 1 built on 2026-12-24.

**The certificate is made so that it cannot be misused.** The root you install signs one certificate, for this hub's
name and address, and then its key is deleted. It is also marked as valid for that name only. So nobody can ever use it
to pose as another site. The iPhone simulator accepted this form as trusted; in Chrome it was tried only behind the warning.

The price of the deleted key: the certificate cannot be renewed. After about two years (Apple's limit, *inferred*), or when
the hub gets another name, every device that installed it installs a new one.

## 3. Decisions: how it works

**D1. A real device, not a special case.** The page speaks the boards' own protocol. So everything there is works with it
at once: presence, `fr` commands, bindings, flows, windows, captures, the iPhone app, a second hub. The hub learns no
"web device".

**D2. A new package, `@fractonica/node`: a device in TypeScript.** The page is built on it, and you can build your own:

```ts
const node = createNode({ hub, name: 'studio', instances: {
  cam:    camera({ frames: myPictures }),
  button: button(),
} });
node.instances.button.click();
```

- It runs in a browser and in Node.js, so a Raspberry Pi or a script can be a device in twenty lines.
- The other way was to compile the boards' C++ to WebAssembly. It would keep one implementation. But it needs threads,
  which browsers give only under extra rules, and each instrument needs JavaScript around it anyway. The byte formats
  are already generated for TypeScript from the same schema and use nothing a browser lacks (read in the code).
- Against drifting apart: the shared test vectors, and the same hub tests run against both.

**D3. Two new sockets on the client port, signed in.** A browser cannot open the boards' plain TCP connection.
- `GET /v1/node`: the boards' messages, each as one binary message, after the app's token.
- `GET /v1/node/stream/<id>`: its pictures and sound going up; they enter where a board's do.
- Both need the right `node`. Only the hub's door is new; behind it is the router the boards use.

**D4. Screen: one new command, `show`, on the capability boards with a display have.** `fr.display` 1.4 gets the trait
`page` for a screen that can show anything, and:

| `show` | |
|---|---|
| `text` | large, centred, fitted; with a colour and an emoji if you like |
| `image`, `video`, `sound` | a file; the page gets it from the hub |
| `view` | a camera, microphone or value of any board, live |
| `page` | your own HTML, or an address |
| `clock` | the Fractonica clock again |

- For how long, or until the next. What is shown is a property, so you see it on the dashboard.
- The simple drawing commands and layouts of `fr.display` work too. So one layout fits a board's display and this page.
- The iPhone's screen (PHONE-1 stage C) can take the same command later.

**D5. Your page can talk back.** A page you send has `fractonica.say('lights', { on: true })`. That is an event of the
device, so a flow can start from it. And `fractonica.on('…')` hears what is sent to it. So a control panel is one HTML
file. It runs in a closed frame: it cannot read the device's token or use its camera.

**D6. Inputs.**
- `button`: the whole screen, whenever the clock or a text is shown. A flow can take a photo with it, as your big button does.
- `touch`: where and how (tap, long press, swipe), as on boards with a touch display.
- `keys`: a new small capability, `fr.keys`. Only while the page is in front. It says so on the screen, because typed
  letters go to the hub.

**D7. Sound.** `speaker` is `fr.audio_out`: tones, files, volume. A browser allows sound only after a press: that is what
START is for.

**D8. Camera and microphone start OFF, with a switch each.** As on the phone. The browser asks as well. While one is
live the page says so, with STOP. A phone has `back` and `front`, a computer `cam`.

**D9. It lives while the page is open.** Reload it: the same device, back by itself, but after START again if it had
sound or a camera. In the background it stays connected on a computer (*inferred*: to be measured). A phone that is
locked is away, and the hub says ASLEEP. The page keeps the screen on while it is in front.

**D10. The core draws the clock and gives the time.** `packages/time`, the same WebAssembly as the dashboard. The page
computes no Fractonica value itself, and in PURE mode shows no Earth unit.

**D11. Whose is it.** The page pairs as a client of kind `browser` that may only be a device (`node`) and watch what it is
told to show (`devices`). It may **not** read or write your journal: a tablet on the wall can be picked up by anybody.
FORGET on the page unpairs it. `fr records client revoke` does too.

## 4. Stages

| Stage | What | Then you can |
|---|---|---|
| **A** | `@fractonica/node`; the two sockets; the page with clock, `show`, `button`, `touch`, `speaker`; PAIR › A BROWSER | hang up a tablet, show anything on it, press it |
| **B** | the hub's certificate and `https`; `cam`, `mic`, their switches | use a laptop or a tablet as a camera |
| **C** | `fr.keys`; pages that talk back (D5); motion and vibration where the browser has them; an example for Node.js | build your own panels and devices |

Each is one round with its own tests: private hubs, headless Chrome with a made-up camera. A and C change the registry, so
the hubs restart once for each.

**Done when**, on your Wi-Fi: a tablet or a laptop paired by QR code in under a minute; a photo from `cam-esp32-2` on its
screen by one press on it; its camera in a window and in the iPhone app for ten minutes; the hub restarted and it is
back within 5 s.

**Not in this round:** working without a hub, notifications while the page is closed, two pages as one device, recording
the screen.

## 5. Risks

| Risk | What is done |
|---|---|
| **The warning teaches people to click warnings away** | the page to open first is plain `http` and explains what comes, once. On an iPhone it offers the certificate and shows the steps |
| Safari forgets a site that is not used for a week, and with it the pairing (*inferred* for your version) | "Add to Home Screen" keeps it; otherwise scan again: the hub knows the name again only if the browser kept its id |
| The hub's address changes at home | the page uses the hub's name (`….local`), not its number. Old Android versions do not know such names (*inferred*): there, scan again |
| Two implementations of the node protocol | D2: shared vectors, the same hub tests |
| A browser slows down pages in the background | the connection runs in a worker; measured in stage A |
| Any HTML you send runs on that device | in a closed frame, and only what you, or an app with the right `devices`, sends |
| JPEG pictures cost the tablet battery and heat | the rate steps down as on the phone (PHONE-1 D6) |

## 6. What was tried today

Scratch programs, nothing in the repository: a small `http` and `https` server, a throwaway root with a deleted key and a
name limit, an 820-day certificate. Headless Chrome with its own made-up camera and microphone; a throwaway iPhone
simulator, removed afterwards. The table in §2 is the result. **Not tried:** a real iPhone, Android, Firefox, the way to
install the certificate in iOS's Settings, a page in the background.

## 7. As built: stage A

How to use it: [the manual](../user-manual.md#a-browser-as-a-device). How it works: [spec 13 §13.11](../spec/13-clients.md).
Here is only what was decided while building, and what is different from §1 to §4.

| Piece | Where |
|---|---|
| `@fractonica/node`: the link, pairing, `button`, `touch`, `screen`, `speaker`, `camera` | `packages/node` |
| The page at `/device` | `packages/device-page` (Vite, no framework) |
| Its sockets and files on the client port | `packages/hub/src/records/web-node.ts`, `page.ts`; `links/web.ts` |
| `fr.display` 1.4, `show`; the op `screen_show`; what a screen is kept | `schema/capabilities/display.cap.yaml`; `packages/protocol/src/ops/screen.ts`; `packages/hub/src/screens/` |
| `fr screen`; PAIR › A BROWSER; SHOW on a screen's page | `packages/cli/src/screen.ts`; dashboard `pages/devices/pair.tsx`, `pages/device/panels/show.tsx` |
| The flow block `show` | `packages/protocol/src/flow-spec.ts`, `packages/hub/src/flow/` |

**Different from the plan**

1. **A paired browser may do even less than D11 said.** Its only right is `node`, without `devices`. What it may watch and fetch is
   what its own screen was told to show, for as long as it shows it.
2. **`fractonica.say` and `fractonica.on` (D5) are stage C**, as the table in §4 has it. A page of your own can be shown now, and does not talk back.
3. **`camera` is in the library already**, small, because the socket for streams going up needed something to try it with. The page does
   not use it: that is stage B.
4. **A flow can write on a screen** (block `show`). Not in the plan, but "a photo on its screen by one press on it" (§4) needs it.
5. **The alias is not `web-1`**: it is the name given with the code, else what the browser runs on (`ipad`, `mac`).

**Decided on the way**

1. What a screen shows is kept on the hub's disk (`FR_HOME/screens`), one thing a screen, and the page remembers the last `show`. So
   both a reload and a hub restart bring it back.
2. A file goes to the page under an address with a secret of its own (a ticket), because a film or a frame in a page cannot
   carry a token. The next `show` ends it.
3. Two windows are one device. The second takes over, the first says so and has USE HERE.
4. The QR code is the page's own address, with the code after `#`: a device's camera opens it, and the code is never sent
   to a server or kept in its log. By name (`.local`) or by number.
5. The whole screen is the button, except on a page of your own and a layout. Any press counts as START.
6. Sound before START is refused with BUSY, in words. It is not queued: a bell an hour late helps nobody.
7. What the browser cannot show is refused, and what was there before stays.
8. Another window size is another panel, so the device comes back anew. Rotating a tablet is that too: about a second.
9. The connection's timers run in a worker, so a hidden page keeps its beat.
10. The drawing commands and layouts of `fr.display` draw as on a board, with a board's defaults.
11. The hub reads a device's traits from its own descriptor when it has no build of its firmware. A browser never has one. A
    board flashed on another machine gains by it too: its traits are no longer unknown.

**Known limits**

- An entry shown must be in the store of the hub that has the screen.
- A site that forbids being framed stays empty, and nothing can tell why: the browser does not say.
- No `snapshot` of a page.
- An iPhone keeps "Add to Home Screen" apart from Safari (*inferred*): pair it from there, or again.

**Registry:** 174 ops, REGISTRY_HASH `a5c58d088181`. A hub that runs an older one needs a restart, and both pages built
(`fr doctor --fix`). Boards need nothing: they answer `show` as unsupported, and only a board flashed anew knows the word.

## 8. What was tried: stage A

In headless Chrome on this Mac, against private hubs (`tools/device-page-check.ts`, 27 checks): paired by the link, the
clock, START, a tone without a gap, texts short and long, a picture, a broken picture refused, a film, a sound, an own page, another
device's camera, microphone and values, a layout with its button, brightness, Identify, another window size, a reload, two
windows, FORGET, a wrong code.

| | |
|---|---|
| Back after the hub restarted | 0.7 to 1.0 s after the hub |
| Hidden behind another tab | 7 minutes, online all the time |
| A text, from the call until it is on the screen | under 0.1 s, all on one machine |

The dashboard's PAIR and SHOW were driven in Chrome too, at 1440 and 390 px, and the QR code on the screen was read back.
The library has its own suite against a real hub process (`packages/hub/test/web-w1.test.ts`), with the photo of one device
on the screen of another by one press.

**A fault found by a test and fixed:** sound at another rate than the machine's lost a sample
at some seams of its blocks (faint clicks, *inferred*: nobody listened).

**Not tried:** any real tablet or phone, Safari, Firefox, Android; Wi-Fi in between; a real board's camera on the page; hours of running;
whether the silent film keeps a tablet's screen on (*inferred*: over plain `http` the browser gives nothing better). So of
"Done when" (§4) only the hub restart is measured. The rest waits for your tablet.

## 9. As built: stage B

How to use it: [the manual](../user-manual.md#a-browser-as-a-device). How it works: [spec 13 §13.11 and §13.12](../spec/13-clients.md).

| Piece | Where |
|---|---|
| The certificate: made without openssl, by the hub itself | `packages/hub/src/records/cert.ts` |
| The client port over `https`, 7425 | `records/server.ts`, `index.ts`; `--client-tls-port` |
| `fr records cert [--renew]`; the state in `fr records status` and `fr hub status` | op `client_cert`, `packages/protocol/src/ops/https.ts` |
| Going on from another address as the same device | `POST /v1/me/move`; `node.move()` |
| `microphone`, and `camera` with a switch and STOP | `packages/node/src/instruments/` |
| The page's cameras, microphone, switches, LIVE line, and the way to the secure page | `packages/device-page/src/`: `eye.ts`, `mic.ts`, `media.ts`, `main.ts` |

**Decided on the way**

1. **`https` stands beside `http`, on a port of its own.** Apps, workers and every paired page go on as they were. A browser
   that needs no camera never sees a warning.
2. **The way there is a button in the page's panel**, CAMERA AND MICROPHONE. It explains the warning before it comes; on an iPhone it
   gives the certificate and the four steps.
3. **A page that goes over stays the device it was.** A browser keeps what a page remembers apart for each address, so the page
   takes a code with it. The old page then says where the device is now.
4. **The certificate is for the name and the address at the time it is made.** A new address alone makes no new one, or every iPhone
   would have to install again when the router hands out another number.
5. **The switches start off, and are kept.** After a reload Chrome's camera is back by itself, the microphone after START.
6. **A capture waits for a camera that is in use** on a phone, and is refused at once for one that is switched off.
7. **JPEGs are made in a worker.** On the page's own thread a browser makes them when it finds time.
8. The secure page cannot show a plain `http` address, and the hub says so instead of leaving the screen empty.

**Faults found by the tests and fixed**

- The certificate of a hub known only by its number was refused by OpenSSL. (An address in the certificate's name field was read as a host name.)
- The page sent the same picture up to 300 times a second. It sends each once now.
- A page behind another window made 1 picture a second. It makes 20 now, all the made-up camera gives.

**Known limits**

- The iPhone app calls a browser's camera "phone" (`ios`, a word to change there).
- `fr audio record` and captures of the microphone are mono, like a board's.
- Whoever watches over 7424 (the app, the dashboard on another machine) gets the pictures unencrypted.

**Registry:** 175 ops, REGISTRY_HASH `0028ba8ff086`. A hub that runs an older one needs a restart, and both pages built (`fr doctor --fix`).

## 10. What was tried: stage B

In headless Chrome on this Mac, with Chrome's own made-up camera and microphone, on private hubs
(`tools/device-secure-check.ts`, 15 checks; `tools/device-page-check.ts` again, 26): from the plain page through the browser's real
warning to the secure one as the same device; switches, a photo, STOP, a reload, the plain page's words afterwards.

| | |
|---|---|
| Camera live on another screen | 20 pictures a second, all that camera gives; 800 × 600 |
| A film of 3 s by a page nobody looks at | 59 pictures |
| 3 s of the microphone | 48,000 samples of 48,000 |
| START, until the microphone is ready | about 0.05 s |

The certificate was checked by OpenSSL the way a device with the root would do it: this hub's name and address pass, others do not.
The library has its tests against a real hub process (`packages/hub/test/web-w1.test.ts`, `https.test.ts`).

**The owner tried it on 2026-12-24: "works, although the warnings are annoying"** (which devices was not said).

**Not tried here:** a real camera or microphone; any real phone or tablet; Safari and Firefox; installing the certificate in an iPhone's Settings
(a simulator took this form of certificate when stage A was planned, §2); Android's `.local` names; Wi-Fi in between; hours of running;
whether Chrome asks again after about a week.
