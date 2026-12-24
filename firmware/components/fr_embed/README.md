# fr_embed

A Fractonica node inside another program. A program that links it is a device of the fleet, like a board: it has an
address and an alias, it is online while it runs, it shows its battery, it answers `node identify`, and a board can be
bound to it. It can also lend the fleet its cameras, microphones, sensors, buttons, lamps, vibration
(design [phone-p1](../../../docs/design/phone-p1.md) D2, D3) and screen ([screen-s1](../../../docs/design/screen-s1.md) D2). The first user is the iOS app (design [unify-u1-stage3](../../../docs/design/unify-u1-stage3.md) D8).

It is the runtime a board runs (`fr_net`, `fr_core`'s services, `fr_caps`, `fr_proto`) on [`fr_posix`](../fr_posix),
on threads of its own, behind a C header: [`include/fr_node.h`](include/fr_node.h). Nothing of C++ or of the wire shows.

## Use it from Swift

The package is [`Package.swift`](../../../Package.swift) at this repository's root, for iOS 15 and macOS 14:

```swift
.package(path: "../devices"),                                    // this repository
.product(name: "FractonicaNodeCore", package: "devices"),        // in the target's dependencies
```

Do not give your own package the `name:` `FractonicaNode`: it is this one's, and SwiftPM refuses the pair ("unable to
override package"). A target or module of yours may have it.

[`example/main.swift`](example/main.swift) is a whole program: it pairs, starts the node with a camera, a microphone,
two sensors and a button that see, hear and measure nothing real (a disc that goes round, a tone, a slow swing, a place),
and a vibration, a lamp and a screen that only print what they are asked. It takes lines: `battery <percent> <0-3>`, `sleep`, `wake`,
`access <n> <0|1|2>` and `stop <n>` (0 `back`, 1 `mic`, 2 `motion`, 3 `place`, 5 `haptic`, 6 `torch`, 7 `screen`), `hot <0|1>`,
`press <ms>`, `quit`. To try it, with a hub running:

```sh
pnpm fr records pair                                             # prints a code
swift run --scratch-path build/swift-embed fr-embed-example http://<hub>:7424 <code> /tmp/my-node
pnpm fr devices ls                                               # embed-example is there
pnpm fr view embed-example back mic motion                       # its camera, its microphone, its motion, each in a window
pnpm fr sensor read embed-example place                          # a quiet sensor answers when it is asked
pnpm fr send embed-example torch.blink                           # the example prints: lamp 255, lamp out, ...
pnpm fr haptic pulse embed-example --ms 400                      # vibration 100 for 400
pnpm fr send embed-example screen.show '{"what":"text","text":"Dinner"}'   # show text "Dinner"
```

## The steps

1. **Make a device id once** and keep it (on a phone in the Keychain): 12 random hex digits, the second one `2`, `6`,
   `a` or `e`. That marks it as made up; a board's id is its factory MAC and never looks so.
2. **Pair** with a `node` block: `POST /v1/pair` on the client port ([spec 13 §13.10](../../../docs/spec/13-clients.md)).
   The client needs the scope `node`, which a pairing code gives unless it was made with other scopes.
3. **At every start, `PUT /v1/me/node`** with the same block. The answer has everything the node needs, as it is now:
   `addr`, `net`, `alias`, `alias_rev`, `epoch_floor`, `host`, `ip`, `port`.
4. **`fr_node_start()`** with that answer (`hub` is `host:port`, `hub_ip` is `ip`). It connects by itself and keeps
   trying; `on_link` says when the hub took it in.
5. **Its instruments**, if it has any: the section below.
6. **`fr_node_set_battery()`** whenever the battery changes. Only a change is sent.
7. **`fr_node_stop()`** with `FR_NODE_BYE_SLEEP` when the app leaves the screen, `FR_NODE_BYE_SHUTDOWN` when it ends or
   unpairs. Then step 3 again when it is back.

## Its instruments

The program lists what it has in `fr_node_config.instruments` (at most 14), and does what it is asked:

| You are asked or you say | With |
|---|---|
| Run this camera so, or let it rest | `on_camera(instrument, wish)`: sides, quality, pictures a second at most. It comes again in mid-stream when the path is slow or the device hot |
| Here is a picture | `fr_node_give_picture()`: a whole JPEG, **upright**, with its age. Each one as it comes; the newest wins, never queue them |
| Run this microphone at this rate, or let it rest | `on_microphone(instrument, sample_hz)`; 0 is rest |
| Here is sound | `fr_node_give_sound()`: 16-bit mono, in order |
| Measure this often, or let the sensor rest | `on_sensor(instrument, wish)`; `rate_hz` 0 is rest |
| Here is a sample | `fr_node_give_sample()`: a whole number for each channel, in the quantity's small unit (`fr_node_quantity` in the header says which), `FR_NODE_NO_VALUE` for none |
| Shine this brightly, or go dark | `on_lamp(instrument, brightness)`: 1 to 255, 0 is dark. A blink is one call for each flash and each pause |
| Vibrate this strongly for so long, or be still | `on_vibration(instrument, level, ms)`: 1 to 100, for `ms` at most; 0 is still. A pattern is one call for each step and each pause |
| Put this on the screen | `on_show(instrument, show)`: a text, a file, a view, a page, a widget, the clock. Hand it to the hub's page as it is ([spec 13 §13.13](../../../docs/spec/13-clients.md)) |
| It is up, or it did not work | `fr_node_showed()` under the `ref` that came with it, within 10 s |
| This is on the screen now | `fr_node_set_showing()` at each change, also when the page went on by itself |
| Make the screen this bright | `on_brightness(instrument, level)`: 1 to 255 of what it can |
| The button went down, or up | `fr_node_set_pressed()`: the node makes clicks and long presses of it |
| The person switched it off, or the program needs it itself | `fr_node_set_access()` with `OFF`, `TAKEN` and `OPEN` |
| The person pressed STOP | `fr_node_stop_stream()`: it ends for everybody, and only somebody at the hub starts it again. It puts a lamp out and ends a vibration too |
| The device is too warm | `fr_node_set_hot()`: cameras are asked for less, and the hub says why |

- **`http_port`** is `network.node_http_port` of `GET /v1` ([spec 13 §13.2](../../../docs/spec/13-clients.md)); 0 means
  7422. The streams go there, each a POST of its own, as a board's do.
- **The first picture counts.** A photo asked while nothing streams is the first picture given after `on_camera`. Let the
  exposure settle before you give one, or every photo is dark. A stream that gets no picture for 5 s ends with `error`,
  so do not wait longer than that.
- **A picture may have 512 KB.** `fr_node_give_picture()` answers false for a larger one, and when no stream wants it.
- **Wait for the rest.** After `TAKEN` or `OFF`, use the camera for something else only when `on_camera` has said
  `running: false`. Before `fr_node_stop()` stop giving pictures and sound: the node is freed when it returns.
- **A sensor is one clock.** What is measured together is one instrument with up to 16 channels; what has its own rate is
  another. Between streams a sensor is asked for one sample a second, so the hub's overview is never old.
- **`quiet` is for what is nobody's business until it is asked**: a place. It is asked to measure only when somebody reads
  or streams it, and the hub keeps none of its values.
- **`TAKEN` and `OFF` are not the same to a viewer.** A stream that is taken ends `interrupted` and comes back by itself.
  One that is off says so and waits for the switch.
- **A lamp and a vibration do not stay on by themselves.** They end with 0 when a command, STOP, `OFF` or `TAKEN` ends them, and
  10 s after the hub fell silent. `fr_node_stop()` ends them first. Nothing brings them back but a new command.
- **A vibration may only be able to tap.** `ms` comes with the start, so a device that cannot hold a level can choose what fits.
  Show nothing in place of it: the hub sees what was asked, not what the device could do.
- **A screen has two answers.** The hub's command is answered at once: the program took it, or its switch says no. How it went
  comes with `fr_node_showed()`; say `fr_node_set_showing()` before it. One screen a node, with its `width` and `height`.
- **A screen that is `OFF` or `TAKEN` is told nothing more.** What the hub had on it, the program takes away itself, and says so with
  `fr_node_set_showing()`. STOP does nothing to it.
- **Keep the order of the table.** An instrument's place is its port, and bindings and windows know it by that and by its
  name. Add new ones at the end.
- **Consent is the program's.** Nothing here asks a person. Start cameras, microphones and a place `OFF` until somebody switched
  them on, and show what is live. A screen starts `OFF` too, unless the program is nothing but a screen for the hub.

## What to know

- **Callbacks run on the node's thread.** Hand the work to your own queue and return. Never call `fr_node_stop()` from
  one: it waits for that thread.
- **`fr_node_stop()` waits**, usually 0.2 s, so the BYE leaves before the socket closes. Call it off the main thread.
- **One node a process.** A second `fr_node_start()` answers NULL and says so in the log.
- **`data_dir` is the node's own folder.** Its boot counter is there, and a counter that went back would have the hub
  drop the node's frames as duplicates. Keep the folder as long as the device id.
- **`node reboot` starts the node again**, not your program.
- **The names of things.** `node` always, `battery` only with `has_battery`, and each instrument by the name you gave it.
  More kinds (sounds) come in the next stages of design phone-p1.
- **No volts.** A phone knows its battery's share, not its voltage: `mv` is 0, and the hub, the CLI and the dashboard
  show it as not measured. `level` is `low` at 20 % and `critical` at 10 %.
- **The node port has no password.** A device is told apart by its id and address alone, on a network the owner trusts.
  The token protects the client port; it does not protect this one.
- **On iOS** the app needs `NSLocalNetworkUsageDescription`, and iOS stops its threads soon after it leaves the screen:
  stop the node before that. *Not tried yet on a phone.*

## Checks

`node tools/host-test.mjs --embed` builds the package and the example on a Mac, runs the example against a private hub
(`packages/hub/test/embed-node.test.ts`) and compiles the package for iOS. A run without arguments does all but the last.
`firmware/test/host/tests/embed_node_test.cpp` runs the C interface under the sanitizers.

The source list in `Package.swift` is the one of
[`fractonica-posix.cmake`](../fr_posix/fractonica-posix.cmake), plus this component; a test compares them.
