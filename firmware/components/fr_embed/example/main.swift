// A Swift program that is a device of the fleet (design docs/design/unify-u1-stage3.md D8; the guide is ../README.md).
//
//   swift run fr-embed-example <hub's client port> <pairing code> <folder>
//   swift run fr-embed-example http://127.0.0.1:7424 7vjk32px /tmp/my-node
//
// The code comes from `fr records pair`. The program pairs, starts its node with what the hub answered, and takes
// lines: `battery <percent> <0-3>`, `sleep` (as an app that leaves the screen), `wake`, `quit`. Run it again without a
// code (`-`) and it is the same device: the token and the device id are kept in the folder. An app keeps the two in the
// Keychain instead.
//
// It has a camera, `back`, and a microphone, `mic` (design docs/design/phone-p1.md D3), that see and hear nothing real:
// a disc that goes round, and a tone. Watch them with `fr view embed-example back mic`. It also has two sensors (D2) that
// measure nothing real, `motion` (a slow swing) and `place` (which is quiet: it says where it is only when asked), and a
// `button`; and a vibration, `haptic`, a lamp, `torch`, and a screen, `screen` (design docs/design/screen-s1.md), that only
// say what they are asked. More lines, with 0 for the camera, 1 for the microphone, 2 for the motion, 3 for the place, 5 for
// the vibration, 6 for the lamp and 7 for the screen:
// `access <n> <0 open|1 off|2 taken>` (the person's switch, or the program's own use), `stop <n>` (STOP, pressed here),
// `hot <0|1>`, `press <milliseconds>`.
import CoreGraphics
import Foundation
import FractonicaNodeCore
import ImageIO

struct Failure: Error { let text: String }

func say(_ line: String) {
    print(line)
    fflush(stdout)
}

// MARK: The client port (docs/spec/13-clients.md): three requests

func request(_ method: String, _ url: URL, token: String? = nil, body: [String: Any]? = nil) async throws -> [String: Any] {
    var r = URLRequest(url: url, timeoutInterval: 15)
    r.httpMethod = method
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body { r.httpBody = try JSONSerialization.data(withJSONObject: body) }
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

// MARK: The camera, the microphone, the sensors and the button

/// What an instrument is to the node: it runs when the node wants it to, and hands over what it makes. An app has
/// AVCaptureSession and CMMotionManager here. Everything happens on `queue`, so nothing is given once `rest()` has
/// returned.
final class Studio {
    static let camera = 0
    static let microphone = 1
    static let motion = 2
    static let place = 3
    static let button = 4
    static let haptic = 5
    static let torch = 6
    static let screen = 7
    private let queue = DispatchQueue(label: "studio")
    private var node: OpaquePointer?
    private var film: DispatchSourceTimer?
    private var tone: DispatchSourceTimer?
    private var senses: [Int: DispatchSourceTimer] = [:]
    private var turn = 0.0

    func work(for node: OpaquePointer?) { queue.async { self.node = node } }

    /// Before `fr_node_stop()`: the node is gone after it.
    func rest() {
        queue.sync {
            node = nil
            film?.cancel()
            tone?.cancel()
            film = nil
            tone = nil
            senses.values.forEach { $0.cancel() }
            senses = [:]
        }
    }

    /// The node asks a sensor for this many samples a second from now on, or (0) lets it rest. A sample is one whole
    /// number for each channel, in the unit of its quantity.
    func measure(_ sensor: Int, _ wish: fr_node_sensor_wish) {
        queue.async { [self] in
            senses[sensor]?.cancel()
            senses[sensor] = nil
            say("\(sensor == Studio.motion ? "motion" : "place") \(wish.rate_hz)\(wish.streaming ? " streaming" : "")")
            guard wish.rate_hz > 0 else { return }
            senses[sensor] = every(1 / Double(wish.rate_hz)) { [self] in
                let swing = sin(Double(DispatchTime.now().uptimeNanoseconds) / 1e9)
                let sample: [Int32] = sensor == Studio.motion
                    ? [Int32(9807 * swing / 4), 0, -9807, Int32(30_000 * swing)]  // mm/s2 three times, then 1e-3 degree/s
                    : [515_000_000, -1_000_000, Int32.min]                        // 1e-7 degree twice; no height: FR_NODE_NO_VALUE
                _ = fr_node_give_sample(node, sensor, sample, sample.count, 0)
            }
        }
    }

    func press(for seconds: Double) {
        queue.async { [self] in fr_node_set_pressed(node, Studio.button, true) }
        queue.asyncAfter(deadline: .now() + seconds) { [self] in fr_node_set_pressed(node, Studio.button, false) }
    }

    /// Something for the screen. An app hands it to the hub's page and waits for its answer (docs/spec/13-clients.md §13.13);
    /// this one says that it is up: first what is there now, then how the asking went.
    func show(_ ask: fr_node_show) {
        let words = String(cString: ask.text), emoji = String(cString: ask.emoji)
        let kinds = ["clock", "text", "image", "video", "sound", "view", "page", "drawing", "widget"]
        queue.async { [self] in
            say("show \(kinds[Int(ask.what.rawValue)]) \"\(words)\"\(ask.show_id > 0 ? " \(ask.show_id)" : "")")
            let gone = ask.what == FR_NODE_SHOW_WIDGET && ask.show_id == 0  // the widget is taken away
            fr_node_set_showing(node, Studio.screen, gone ? FR_NODE_SHOW_CLOCK : ask.what, words.isEmpty ? emoji : words)
            fr_node_showed(node, Studio.screen, ask.ref, FR_NODE_SHOWED_UP)
        }
    }

    /// The node asks for pictures so from now on; also in between, when the network is slow or the device is hot.
    func see(_ wish: fr_node_camera_wish) {
        queue.async { [self] in
            film?.cancel()
            film = nil
            say(wish.running ? "camera \(wish.long_side)x\(wish.short_side) quality \(wish.quality) fps \(wish.max_fps)" : "camera rests")
            guard wish.running else { return }
            let fps = wish.max_fps == 0 ? 30.0 : min(30, Double(wish.max_fps))
            film = every(1 / fps) { [self] in
                turn += 1 / (fps * 4)
                // upright, as a phone is held: the short side is the width
                guard let jpeg = picture(width: Int(wish.short_side), height: Int(wish.long_side), quality: wish.quality) else { return }
                jpeg.withUnsafeBytes { _ = fr_node_give_picture(node, Studio.camera, $0.bindMemory(to: UInt8.self).baseAddress, jpeg.count, 0) }
            }
        }
    }

    /// Sound at this rate from now on, or (0) none.
    func hear(_ hz: UInt32) {
        queue.async { [self] in
            tone?.cancel()
            tone = nil
            say(hz > 0 ? "microphone \(hz)" : "microphone rests")
            guard hz > 0 else { return }
            let began = DispatchTime.now().uptimeNanoseconds
            var at = 0
            tone = every(0.02) { [self] in
                // as many samples as time has passed: a real microphone's clock does that by itself
                let due = Int(Double(DispatchTime.now().uptimeNanoseconds - began) / 1e9 * Double(hz))
                let samples = (at..<due).map { Int16(9000 * sin(2 * .pi * 440 * Double($0) / Double(hz))) }
                at = due
                _ = samples.withUnsafeBufferPointer { fr_node_give_sound(node, Studio.microphone, $0.baseAddress, $0.count) }
            }
        }
    }

    private func every(_ seconds: Double, _ work: @escaping () -> Void) -> DispatchSourceTimer {
        let t = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
        t.schedule(deadline: .now(), repeating: seconds, leeway: .milliseconds(1))
        t.setEventHandler(handler: work)
        t.resume()
        return t
    }

    private func picture(width: Int, height: Int, quality: UInt8) -> Data? {
        let space = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        ctx.setFillColor(red: 0.05, green: 0.07, blue: 0.09, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let r = Double(min(width, height)) / 6
        let x = Double(width) / 2 + cos(turn * 2 * .pi) * r * 1.8
        let y = Double(height) / 2 + sin(turn * 2 * .pi) * r * 1.8
        ctx.setFillColor(red: 0.55, green: 0.95, blue: 0.91, alpha: 1)
        ctx.fillEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
        let data = NSMutableData()
        guard let image = ctx.makeImage(), let to = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(to, image, [kCGImageDestinationLossyCompressionQuality: Double(quality) / 100] as CFDictionary)
        return CGImageDestinationFinalize(to) ? data as Data : nil
    }
}

// MARK: The node

/// The node of this program: `fr_node.h` with Swift's strings.
final class Node {
    private var raw: OpaquePointer?
    private let studio = Studio()

    /// `answer` is the hub's `node` object. nil when the runtime will not start with it; the log says why.
    /// `http` is `network.node_http_port` of the hub's `GET /v1`: where its cameras' and microphones' streams go.
    init?(folder: String, board: String, profile: String, version: String, answer: [String: Any], http: Int, battery: (UInt8, UInt32), access: [fr_node_access]) {
        func text(_ key: String) -> String { answer[key] as? String ?? "" }
        func number(_ key: String) -> Int { (answer[key] as? NSNumber)?.intValue ?? 0 }
        var c = fr_node_config()
        c.addr = UInt16(number("addr"))
        c.net = UInt16(number("net"))
        c.alias_rev = UInt32(number("alias_rev"))
        c.epoch_floor = UInt16(number("epoch_floor"))
        c.http_port = UInt16(http)
        c.has_battery = true
        c.battery_percent = battery.0
        c.battery_charger = fr_node_charger(rawValue: battery.1)
        // Called on the node's threads, and `@convention(c)`, so they see nothing of this object but `ctx`.
        c.ctx = Unmanaged.passUnretained(studio).toOpaque()
        c.on_camera = { ctx, _, wish in
            if let ctx, let wish { Unmanaged<Studio>.fromOpaque(ctx).takeUnretainedValue().see(wish.pointee) }
        }
        c.on_microphone = { ctx, _, hz in
            if let ctx { Unmanaged<Studio>.fromOpaque(ctx).takeUnretainedValue().hear(hz) }
        }
        c.on_sensor = { ctx, sensor, wish in
            if let ctx, let wish { Unmanaged<Studio>.fromOpaque(ctx).takeUnretainedValue().measure(sensor, wish.pointee) }
        }
        // An app has CHHapticEngine here, and the torch of its AVCaptureDevice: both on a queue of their own.
        c.on_vibration = { _, _, level, ms in say(level > 0 ? "vibration \(level) for \(ms)" : "vibration ends") }
        c.on_lamp = { _, _, brightness in say(brightness > 0 ? "lamp \(brightness)" : "lamp out") }
        c.on_show = { ctx, _, show in
            if let ctx, let show { Unmanaged<Studio>.fromOpaque(ctx).takeUnretainedValue().show(show.pointee) }
        }
        c.on_brightness = { _, _, level in say("brightness \(level)") }
        c.on_identify = { _ in say("identify") }
        c.on_link = { _, up in say(up ? "link up" : "link down") }
        c.on_log = { _, line in if let line { say("log " + String(cString: line)) } }
        // fr_node_start() copies the strings, so they need to live only until it returns.
        let strings = [folder, text("device_id"), board, profile, version, text("alias"), "\(text("host")):\(number("port"))", text("ip"),
                       "back", "mic", "motion", "place", "button", "ax", "ay", "az", "turn", "lat", "lon", "height",
                       "haptic", "torch", "screen"].map { strdup($0) }
        defer { strings.forEach { free($0) } }
        c.data_dir = UnsafePointer(strings[0])
        c.device_id = UnsafePointer(strings[1])
        c.board = UnsafePointer(strings[2])
        c.profile = UnsafePointer(strings[3])
        c.version = UnsafePointer(strings[4])
        c.alias = UnsafePointer(strings[5])
        c.hub = UnsafePointer(strings[6])
        c.hub_ip = UnsafePointer(strings[7])
        // Their order is their number, and stands for their ports: keep it, and add new ones at the end.
        var back = fr_node_instrument()
        back.kind = FR_NODE_CAMERA
        back.name = UnsafePointer(strings[8])
        back.access = access[Studio.camera]
        back.size = FR_NODE_SIZE_HD
        back.max_size = FR_NODE_SIZE_FHD
        var mic = fr_node_instrument()
        mic.kind = FR_NODE_MICROPHONE
        mic.name = UnsafePointer(strings[9])
        mic.access = access[Studio.microphone]
        mic.sample_hz = 48000
        func channel(_ name: Int, _ quantity: fr_node_quantity) -> fr_node_channel {
            fr_node_channel(name: UnsafePointer(strings[name]), quantity: quantity)
        }
        let moves = [channel(13, FR_NODE_ACCELERATION), channel(14, FR_NODE_ACCELERATION), channel(15, FR_NODE_ACCELERATION), channel(16, FR_NODE_TURN_RATE)]
        let wheres = [channel(17, FR_NODE_POSITION), channel(18, FR_NODE_POSITION), channel(19, FR_NODE_LENGTH)]
        var motion = fr_node_instrument()
        motion.kind = FR_NODE_SENSOR
        motion.name = UnsafePointer(strings[10])
        motion.access = access[Studio.motion]
        motion.max_rate_hz = 100
        var place = motion
        place.name = UnsafePointer(strings[11])
        place.access = access[Studio.place]
        place.max_rate_hz = 1
        place.quiet = true  // where somebody is goes out only when it is asked for
        var button = fr_node_instrument()
        button.kind = FR_NODE_BUTTON
        button.name = UnsafePointer(strings[12])
        var haptic = fr_node_instrument()
        haptic.kind = FR_NODE_VIBRATION
        haptic.name = UnsafePointer(strings[20])
        haptic.access = access[Studio.haptic]
        var torch = fr_node_instrument()
        torch.kind = FR_NODE_LAMP
        torch.name = UnsafePointer(strings[21])
        torch.access = access[Studio.torch]
        var screen = fr_node_instrument()
        screen.kind = FR_NODE_SCREEN
        screen.name = UnsafePointer(strings[22])
        screen.access = access[Studio.screen]
        screen.width = 390
        screen.height = 844
        raw = moves.withUnsafeBufferPointer { m in
            wheres.withUnsafeBufferPointer { w in
                motion.channels = m.baseAddress
                motion.channel_count = m.count
                place.channels = w.baseAddress
                place.channel_count = w.count
                return [back, mic, motion, place, button, haptic, torch, screen].withUnsafeBufferPointer {
                    c.instruments = $0.baseAddress
                    c.instrument_count = $0.count
                    return fr_node_start(&c)
                }
            }
        }
        if raw == nil { return nil }
        studio.work(for: raw)
    }

    func access(_ instrument: Int, _ to: fr_node_access) { fr_node_set_access(raw, instrument, to) }
    func press(for seconds: Double) { studio.press(for: seconds) }
    func stopStream(_ instrument: Int) { fr_node_stop_stream(raw, instrument) }
    func hot(_ hot: Bool) { fr_node_set_hot(raw, hot) }

    func battery(_ percent: UInt8, _ charger: UInt32) {
        fr_node_set_battery(raw, percent, fr_node_charger(rawValue: charger))
    }

    /// Up to about half a second: an app calls it off its main thread.
    func stop(_ why: fr_node_bye) {
        studio.rest()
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
    // A test's instruments are open; an app's camera, microphone and place stay FR_NODE_OFF until the person switches
    // them on.
    var access = Array(repeating: FR_NODE_OPEN, count: 8)
    /// At every start: the alias and the address may have changed, and the boot counter's floor has.
    func start() async throws -> Node {
        let answer = try await request("PUT", hub.appendingPathComponent("v1/me/node"), token: token, body: block)
        let about = try await request("GET", hub.appendingPathComponent("v1"))
        let http = ((about["network"] as? [String: Any])?["node_http_port"] as? NSNumber)?.intValue ?? 0
        guard let node = Node(folder: folder.appendingPathComponent("node").path, board: "mac", profile: "embed-example",
                              version: "1.0", answer: answer, http: http, battery: battery, access: access)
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
        case "access" where words.count == 3:
            if let i = Int(words[1]), i < access.count, let to = UInt32(words[2]), to <= 2 {
                access[i] = fr_node_access(rawValue: to)
                node?.access(i, access[i])
            }
        case "stop" where words.count == 2:
            node?.stopStream(Int(words[1]) ?? 0)
        case "press" where words.count == 2:
            node?.press(for: (Double(words[1]) ?? 100) / 1000)
        case "hot" where words.count == 2:
            node?.hot(words[1] == "1")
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
