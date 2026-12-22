// A Swift program that is a device of the fleet (design docs/design/unify-u1-stage3.md D8; the guide is ../README.md).
//
//   swift run fr-embed-example <hub's client port> <pairing code> <folder>
//   swift run fr-embed-example http://127.0.0.1:7424 7vjk32px /tmp/my-node
//
// The code comes from `fr records pair`. The program pairs, starts its node with what the hub answered, and takes
// lines: `battery <percent> <0-3>`, `sleep` (as an app that leaves the screen), `wake`, `quit`. Run it again without a
// code (`-`) and it is the same device: the token and the device id are kept in the folder. An app keeps the two in the
// Keychain instead. Only Foundation and the package are used.
import Foundation
import FractonicaNodeCore

struct Failure: Error { let text: String }

func say(_ line: String) {
    print(line)
    fflush(stdout)
}

// MARK: The client port (docs/spec/13-clients.md): two requests

func request(_ method: String, _ url: URL, token: String? = nil, body: [String: Any]) async throws -> [String: Any] {
    var r = URLRequest(url: url, timeoutInterval: 15)
    r.httpMethod = method
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    r.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (data, response) = try await URLSession.shared.data(for: r)
    let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else {
        throw Failure(text: "\(method) \(url.path): \(status) \(json["error"] ?? "")")
    }
    return json
}

/// 12 hex digits, locally administered (spec 13 §13.10): made once.
func newDeviceID() -> String {
    var b = (0..<6).map { _ in UInt8.random(in: 0...255) }
    b[0] = (b[0] & 0xFC) | 0x02
    return b.map { String(format: "%02x", $0) }.joined()
}

// MARK: The node

/// The node of this program: `fr_node.h` with Swift's strings.
final class Node {
    private var raw: OpaquePointer?

    /// `answer` is the hub's `node` object. nil when the runtime will not start with it; the log says why.
    init?(folder: String, board: String, profile: String, version: String, answer: [String: Any], battery: (UInt8, UInt32)) {
        func text(_ key: String) -> String { answer[key] as? String ?? "" }
        func number(_ key: String) -> Int { (answer[key] as? NSNumber)?.intValue ?? 0 }
        var c = fr_node_config()
        c.addr = UInt16(number("addr"))
        c.net = UInt16(number("net"))
        c.alias_rev = UInt32(number("alias_rev"))
        c.epoch_floor = UInt16(number("epoch_floor"))
        c.has_battery = true
        c.battery_percent = battery.0
        c.battery_charger = fr_node_charger(rawValue: battery.1)
        // Called on the node's thread, and `@convention(c)`: a real app passes itself through `ctx`.
        c.on_identify = { _ in say("identify") }
        c.on_link = { _, up in say(up ? "link up" : "link down") }
        c.on_log = { _, line in if let line { say("log " + String(cString: line)) } }
        // fr_node_start() copies the strings, so they need to live only until it returns.
        let strings = [folder, text("device_id"), board, profile, version, text("alias"), "\(text("host")):\(number("port"))", text("ip")].map { strdup($0) }
        defer { strings.forEach { free($0) } }
        c.data_dir = UnsafePointer(strings[0])
        c.device_id = UnsafePointer(strings[1])
        c.board = UnsafePointer(strings[2])
        c.profile = UnsafePointer(strings[3])
        c.version = UnsafePointer(strings[4])
        c.alias = UnsafePointer(strings[5])
        c.hub = UnsafePointer(strings[6])
        c.hub_ip = UnsafePointer(strings[7])
        raw = fr_node_start(&c)
        if raw == nil { return nil }
    }

    func battery(_ percent: UInt8, _ charger: UInt32) {
        fr_node_set_battery(raw, percent, fr_node_charger(rawValue: charger))
    }

    /// Up to about half a second: an app calls it off its main thread.
    func stop(_ why: fr_node_bye) {
        fr_node_stop(raw, why)
        raw = nil
    }
}

// MARK: The program

let args = CommandLine.arguments
guard args.count == 4, let hub = URL(string: args[1]) else {
    say("usage: fr-embed-example <http://hub:7424> <code or -> <folder>")
    exit(64)
}
let folder = URL(fileURLWithPath: args[3], isDirectory: true)
let kept = folder.appendingPathComponent("client.json")

umask(0o077)  // the token is this user's alone
do {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var saved = (try? JSONSerialization.jsonObject(with: Data(contentsOf: kept))) as? [String: String] ?? [:]
    let block: [String: Any] = ["device_id": saved["device_id"] ?? newDeviceID(), "board": "mac", "profile": "embed-example"]
    if args[2] != "-" {
        let paired = try await request("POST", hub.appendingPathComponent("v1/pair"),
                                       body: ["code": args[2], "name": "Embed Example", "node": block])
        guard let token = paired["token"] as? String else { throw Failure(text: "no token in the answer") }
        saved = ["token": token, "device_id": block["device_id"] as! String]
        try JSONSerialization.data(withJSONObject: saved).write(to: kept, options: .atomic)
        say("paired")
    }
    guard let token = saved["token"] else { throw Failure(text: "not paired: give a code") }

    var battery: (UInt8, UInt32) = (80, 2)
    /// At every start: the alias and the address may have changed, and the boot counter's floor has.
    func start() async throws -> Node {
        let answer = try await request("PUT", hub.appendingPathComponent("v1/me/node"), token: token, body: block)
        guard let node = Node(folder: folder.appendingPathComponent("node").path, board: "mac", profile: "embed-example",
                              version: "1.0", answer: answer, battery: battery)
        else { throw Failure(text: "the node did not start") }
        say("started \(block["device_id"]!)")
        return node
    }

    var node: Node? = try await start()
    while let line = readLine() {
        let words = line.split(separator: " ")
        switch words.first {
        case "battery" where words.count == 3:
            battery = (UInt8(words[1]) ?? 0, UInt32(words[2]) ?? 0)
            node?.battery(battery.0, battery.1)
        case "sleep":
            node?.stop(FR_NODE_BYE_SLEEP)
            node = nil
            say("asleep")
        case "wake":
            if node == nil { node = try await start() }
        case "quit":
            node?.stop(FR_NODE_BYE_SHUTDOWN)
            say("stopped")
            exit(0)
        default:
            say("? \(line)")
        }
    }
    node?.stop(FR_NODE_BYE_SHUTDOWN)
} catch {
    say("error \((error as? Failure)?.text ?? error.localizedDescription)")
    exit(1)
}
