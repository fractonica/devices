# fr_embed

A Fractonica node inside another program. A program that links it is a device of the fleet, like a board: it has an
address and an alias, it is online while it runs, it shows its battery, it answers `node identify`, and a board can be
bound to it. It can also lend the fleet its cameras and microphones (design
[phone-p1](../../../docs/design/phone-p1.md) D3). The first user is the iOS app (design [unify-u1-stage3](../../../docs/design/unify-u1-stage3.md) D8).

It is the runtime a board runs (`fr_net`, `fr_core`'s services, `fr_caps`, `fr_proto`) on [`fr_posix`](../fr_posix),
on threads of its own, behind a C header: [`include/fr_node.h`](include/fr_node.h). Nothing of C++ or of the wire shows.

## Use it from Swift

The package is [`Package.swift`](../../../Package.swift) at this repository's root, for iOS 17 and macOS 14:

```swift
.package(path: "../devices"),                                    // this repository
.product(name: "FractonicaNodeCore", package: "devices"),        // in the target's dependencies
```

Do not give your own package the `name:` `FractonicaNode`: it is this one's, and SwiftPM refuses the pair ("unable to
override package"). A target or module of yours may have it.

[`example/main.swift`](example/main.swift) is a whole program: it pairs, starts the node with a camera and a microphone
that see and hear nothing real (a disc that goes round, a tone), and takes lines: `battery <percent> <0-3>`, `sleep`,
`wake`, `access <0|1> <0|1|2>`, `stop <0|1>`, `hot <0|1>`, `quit`. To try it, with a hub running:

```sh
pnpm fr records pair                                             # prints a code
swift run --scratch-path build/swift-embed fr-embed-example http://<hub>:7424 <code> /tmp/my-node
pnpm fr devices ls                                               # embed-example is there
pnpm fr view embed-example back mic                              # its camera and its microphone, each in a window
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

## Cameras and microphones

The program lists what it has in `fr_node_config.instruments`, and does what it is asked:

| You are asked or you say | With |
|---|---|
| Run this camera so, or let it rest | `on_camera(instrument, wish)`: sides, quality, pictures a second at most. It comes again in mid-stream when the path is slow or the device hot |
| Here is a picture | `fr_node_give_picture()`: a whole JPEG, **upright**, with its age. Each one as it comes; the newest wins, never queue them |
| Run this microphone at this rate, or let it rest | `on_microphone(instrument, sample_hz)`; 0 is rest |
| Here is sound | `fr_node_give_sound()`: 16-bit mono, in order |
| The person switched it off, or the program needs it itself | `fr_node_set_access()` with `OFF`, `TAKEN` and `OPEN` |
| The person pressed STOP | `fr_node_stop_stream()`: it ends for everybody, and only somebody at the hub starts it again |
| The device is too warm | `fr_node_set_hot()`: cameras are asked for less, and the hub says why |

- **`http_port`** is `network.node_http_port` of `GET /v1` ([spec 13 §13.2](../../../docs/spec/13-clients.md)); 0 means
  7422. The streams go there, each a POST of its own, as a board's do.
- **The first picture counts.** A photo asked while nothing streams is the first picture given after `on_camera`. Let the
  exposure settle before you give one, or every photo is dark. A stream that gets no picture for 5 s ends with `error`,
  so do not wait longer than that.
- **A picture may have 512 KB.** `fr_node_give_picture()` answers false for a larger one, and when no stream wants it.
- **Wait for the rest.** After `TAKEN` or `OFF`, use the camera for something else only when `on_camera` has said
  `running: false`. Before `fr_node_stop()` stop giving pictures and sound: the node is freed when it returns.
- **`TAKEN` and `OFF` are not the same to a viewer.** A stream that is taken ends `interrupted` and comes back by itself.
  One that is off says so and waits for the switch.
- **Keep the order of the table.** An instrument's place is its port, and bindings and windows know it by that and by its
  name. Add new ones at the end.
- **Consent is the program's.** Nothing here asks a person. Start cameras and microphones `OFF` until somebody switched
  them on, and show what is live.

## What to know

- **Callbacks run on the node's thread.** Hand the work to your own queue and return. Never call `fr_node_stop()` from
  one: it waits for that thread.
- **`fr_node_stop()` waits**, usually 0.2 s, so the BYE leaves before the socket closes. Call it off the main thread.
- **One node a process.** A second `fr_node_start()` answers NULL and says so in the log.
- **`data_dir` is the node's own folder.** Its boot counter is there, and a counter that went back would have the hub
  drop the node's frames as duplicates. Keep the folder as long as the device id.
- **`node reboot` starts the node again**, not your program.
- **The names of things.** `node` always, `battery` only with `has_battery`, and each instrument by the name you gave it.
  More kinds (sensors, sounds, haptics, a screen) come in the next stages of design phone-p1.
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
