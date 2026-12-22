# fr_embed

A Fractonica node inside another program. A program that links it is a device of the fleet, like a board: it has an
address and an alias, it is online while it runs, it shows its battery, it answers `node identify`, and a board can be
bound to it. The first user is the iOS app (design [unify-u1-stage3](../../../docs/design/unify-u1-stage3.md) D8).

It is the runtime a board runs (`fr_net`, `fr_core`'s services, `fr_caps`, `fr_proto`) on [`fr_posix`](../fr_posix),
on one thread, behind a C header: [`include/fr_node.h`](include/fr_node.h). Nothing of C++ or of the wire shows.

## Use it from Swift

The package is [`Package.swift`](../../../Package.swift) at this repository's root, for iOS 17 and macOS 14:

```swift
.package(path: "../devices"),                                    // this repository
.product(name: "FractonicaNodeCore", package: "devices"),        // in the target's dependencies
```

Do not give your own package the `name:` `FractonicaNode`: it is this one's, and SwiftPM refuses the pair ("unable to
override package"). A target or module of yours may have it.

[`example/main.swift`](example/main.swift) is a whole program: it pairs, starts the node, and takes lines for the
battery and for going to sleep. To try it, with a hub running:

```sh
pnpm fr records pair                                             # prints a code
swift run --scratch-path build/swift-embed fr-embed-example http://<hub>:7424 <code> /tmp/my-node
pnpm fr devices ls                                               # embed-example is there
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
5. **`fr_node_set_battery()`** whenever the battery changes. Only a change is sent.
6. **`fr_node_stop()`** with `FR_NODE_BYE_SLEEP` when the app leaves the screen, `FR_NODE_BYE_SHUTDOWN` when it ends or
   unpairs. Then step 3 again when it is back.

## What to know

- **Callbacks run on the node's thread.** Hand the work to your own queue and return. Never call `fr_node_stop()` from
  one: it waits for that thread.
- **`fr_node_stop()` waits**, usually 0.2 s, so the BYE leaves before the socket closes. Call it off the main thread.
- **One node a process.** A second `fr_node_start()` answers NULL and says so in the log.
- **`data_dir` is the node's own folder.** Its boot counter is there, and a counter that went back would have the hub
  drop the node's frames as duplicates. Keep the folder as long as the device id.
- **`node reboot` starts the node again**, not your program.
- **The names of things.** `node` and `battery` are the instances of this version, and `battery` only with
  `has_battery`. More kinds come with a generated interface (design unify-u1 D5).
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
