# Fractonica devices

Build an ESP32 node, connect it to a hub and control it through the dashboard, the CLI or a paired app.
The hub can run on a Mac or a Linux board. The standalone clock firmware and simulator live in [clock/](clock/README.md).

## Quick start

For the dashboard and CLI, use Node.js 24.12 or later and pnpm 11. The workspace pins the pnpm version.
The [setup guide](docs/GETTING-STARTED.md) covers USB tooling, Python, ESP-IDF and provisioning.

```sh
git clone https://github.com/fractonica/devices.git
cd devices
pnpm install --frozen-lockfile
pnpm --filter @fractonica/dashboard build
pnpm fr time
```

The time command works without a hub. For a local hub, run `pnpm fr hub start` and open
[the dashboard](http://127.0.0.1:7420/). Use the [user manual](docs/user-manual.md) to pair a client
or provision a board. Review [network access](#security) before starting a hub.

## What runs where

- **Node firmware** (`firmware/`): ESP-IDF v6.1, C++23 components `fr_*` (node runtime, network link, OTA,
  identity, diagnostics, an LVGL display backend), built per *profile* from a hardware library of boards, drivers
  and parts (`hardware/`).
- **One schema** (`schema/`): the wire protocol and the capabilities in YAML. Codegen (`packages/codegen`) turns it
  into C++, TypeScript and golden vectors; `fr gen --check` keeps them in step.
- **The hub** (`packages/hub`): a Node.js daemon that owns the USB ports, provisions, flashes, updates over
  the air, routes and logs, with a React dashboard (`packages/dashboard`).
- **One operation registry** (`packages/protocol`), served as REST, as the `fr` CLI (`packages/cli`) and as MCP
  tools, plus an app SDK (`packages/sdk`) and a Claude Code plugin (`plugin/`).
- **Records** (`packages/hub/src/records`): the hub's data store. Apps, scripts and loggers on the network log
  **records** into it (a journal entry with its photos, a sensor reading) and keep copies in sync, over the **client
  port** (7424) with a token each; `fr records` reads and writes them on the hub's own machine. An embedding worker
  can add search by meaning. It serves the API of the earlier Fractonica app's journal hub and can import that hub's
  data ([spec 12](docs/spec/12-records.md), [13](docs/spec/13-clients.md)).
- **Apps on the network** use the same client port and token to see and drive the boards. An app can itself be a
  device of the fleet ([spec 13](docs/spec/13-clients.md)). Both [Apple](https://github.com/fractonica/ios)
  and [Android](https://github.com/fractonica/android) apps use the [embedded node](firmware/components/fr_embed/README.md)
  via SwiftPM and JNI respectively.
- **Feed** combines journal entries and captures from boards. Choose **by Helion** to see entries grouped into
  four quadrants, or **on the wave** to zoom out across longer periods. [Flows](docs/design/flow-f1.md)
  can automate captures. [Linked hubs](docs/design/multi-hub-m2.md) can share a network.
- **A browser as a device** ([spec 13 §13.11](docs/spec/13-clients.md)): open a page of the hub on any tablet, phone or
  laptop and it is a screen, a button and a speaker of the fleet. `fr screen` puts anything on it. It is made with
  `@fractonica/node` (`packages/node`), a device in TypeScript.
- **Fractonica time** (`packages/time`): the temporal core's WebAssembly build, vendored from the web repository and
  locked, behind `fr time` (no hub needed), the hub's `time_*` operations and its `time.threshold` events.
- **The clock** (`clock/`): the Fractonica clock firmware with its host simulator, a standalone ESP-IDF 5.5
  project. It has run on an ESP32-C6 with a round GC9A01. For a clock on a framework node,
  see the `fr.face` and `fr.rtc` capabilities.

"Core" means two things here: the **temporal core** is the Fractonica clock library, the sibling repository
[`core`](https://github.com/fractonica/core) (`../core`); the **node runtime** is the firmware component `fr_core`.

## Layout

```
firmware/    ESP-IDF 6.1: apps (node, gateway, hwprobe), components fr_*, profiles, partitions, host C++ tests
hardware/    boards, drivers, parts, wiring guides, enclosures (printed cases); bench/bench.example.yaml (an example HIL bench)
schema/      protocol, registry and capabilities (the source of truth), golden vectors (generated)
packages/    TypeScript: protocol, codegen, sdk, host, hub, cli, dashboard (with the Bench page: wiring guides,
             parts), time (the temporal core's wasm build), node and device-page (browser devices)
apps/        example apps a hub runs (fr app new, fr app dev, fr app deploy)
tests/       e2e and HIL gate scenarios (opt-in, need boards), the virtual-fleet sim
tools/       host-test.mjs (host C++ suite, and on a Mac the Swift package), pytools (esptool sidecar)
plugin/      the Claude Code plugin (fr mcp, skills)
docs/        spec/, design/ (decision records the code cites), user-manual.md
clock/       the clock firmware (ESP-IDF 5.5) and its simulator
```

## Development checks

```sh
pnpm typecheck
pnpm fr gen --check
pnpm vitest run packages/dashboard
pnpm test
```

The generator checks the schema outputs and compares vendored files with the sibling `web` checkout
when present. [time.lock](packages/time/time.lock) records the WebAssembly and binding hashes for SPEC 3.1.0.
The [dashboard tokens](packages/dashboard/src/design/tokens.lock) have a separate lock.

For host firmware tests run `node tools/host-test.mjs`. Some hub integration tests need the resulting
`build/host-tests/fr_net_node`. Fleet tests need `node tools/host-test.mjs --fleet`. Hardware tests
require a separately configured bench. See [AGENTS.md](AGENTS.md) for prerequisites and test coverage.

## The Fractonica repositories

| Repository | What it contains |
|---|---|
| [core](https://github.com/fractonica/core) | C99 clock library and the [clock specification](https://github.com/fractonica/core/blob/main/docs/SPEC.md) |
| [web](https://github.com/fractonica/web) | Browser clock, WebAssembly module and JavaScript bindings for [fractonica.com](https://fractonica.com) |
| [ios](https://github.com/fractonica/ios) | SwiftUI clock and journal for iPhone, iPad and Mac, plus Fractonica Device for iOS |
| [android](https://github.com/fractonica/android) | Fractonica and Fractonica Device for Android, built with Kotlin and Compose |
| **[devices](https://github.com/fractonica/devices)** (this repo) | Hub, dashboard, CLI, SDK, node runtime, ESP32 firmware and the [standalone clock](https://github.com/fractonica/devices/tree/main/clock) |

## Security

**A LAN lab, unauthenticated.** Use it on a network you trust, with boards you own:

- Node links (TCP and UDP 7421) and OTA images (HTTP 7422) are served on the local network without authentication.
- The client port (HTTP 7424) asks each app, script and worker for its own token, which limits what that client may
  read, write and drive. A paired app may command the boards unless its code was made with fewer scopes. Nobody may
  flash, build, or read or write a path of the hub's disk through it. It is plain HTTP: tokens, records and files are
  not encrypted, and anyone who can read the network's traffic can take them
  ([spec 13 §13.7](docs/spec/13-clients.md)). The same port over `https` (7425, with a certificate the hub makes itself) is
  there for a browser that lends its camera or microphone; it signs clients in the same way.
- OTA checks an image's integrity (SHA-256), not its authenticity: there is no signature.
- Wi-Fi credentials are stored on each board unencrypted, in NVS (the `fr_ident` partition); on the Mac in
  `~/.fractonica/secrets.json` (mode 0600).
- The hub's API and dashboard listen on loopback only and have no login.

## Documentation

- [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md): from a fresh Mac to a provisioned board, port lending,
  troubleshooting, upgrading.
- [docs/user-manual.md](docs/user-manual.md): task by task, every feature on the bench.
- [docs/spec/](docs/spec/README.md): the framework specification; [docs/design/](docs/design/): decision records.
- [AGENTS.md](AGENTS.md): for coding agents and engineers working in this repository;
  [plugin/AGENTS.md](plugin/AGENTS.md): for agents driving the devices through `fr` or MCP.
- [clock/README.md](clock/README.md): the clock firmware.

## Upgrading

The operation registry changed (the clients' scopes, the record operations, the Fractonica time operations, and before them the port
operations), so
`REGISTRY_HASH` differs from a hub started from older code:
after pulling, run `fr hub restart` and reconnect the MCP server (`/mcp` in Claude Code), and run `fr doctor --fix`
once to point the `fr` shim at `packages/cli/bin/fr.mjs`. [GETTING-STARTED §9](docs/GETTING-STARTED.md#9-upgrading)
lists the other changes in behaviour (the port policy, `fr mcp` no longer starting the hub, job retention).

## Licence

Apache License 2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE). The vendored cJSON
(`firmware/test/host/third_party/cjson/`) keeps its MIT licence.
