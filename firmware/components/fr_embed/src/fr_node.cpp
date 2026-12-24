// The node runtime inside another program, behind fr_node.h (design unify-u1-stage3 D8): fr_posix's core, links,
// Device and loop on one thread, `node` on port 0, `battery` on port 1 when the program has one, and its instruments
// from port 2 on (host_sources.hpp under fr_core's services, whose streams run on two more threads). What a
// Linux node's main() does, without its process: no signal handler, no exit code, a restart in place.
#include "fr_node.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "battery.hpp"  // generated fr::cap::Battery
#include "fr/audio/engine.hpp"
#include "fr/core/node_net.hpp"
#include "fr/core/port.hpp"
#include "fr/hash.hpp"
#include "fr/net/net.hpp"
#include "fr/posix/core.hpp"
#include "fr/posix/device.hpp"
#include "fr/posix/links.hpp"
#include "fr/posix/runner.hpp"
#include "fr/posix/store.hpp"
#include "fr/services/audio_in_service.hpp"
#include "fr/services/button_service.hpp"
#include "fr/services/camera_service.hpp"
#include "fr/services/haptic_service.hpp"
#include "fr/services/led_service.hpp"
#include "fr/services/sensor_service.hpp"
#include "fr/stream/stream.hpp"
#include "host_sources.hpp"
#include "screen_service.hpp"

namespace {

using namespace fr;

constexpr uint16_t kNodePort = 7421;  // spec 05 §5.12.1
constexpr uint8_t kFirstInstrumentPort = 2;
constexpr size_t kInstrumentsMax = 14;  // the ports a descriptor has room for beside `node` and `battery`
constexpr size_t kMicsMax = 2;
constexpr TimeUs kLampHubSilentUs = 10'000'000;  // as HapticService's: a lamp nobody can put out any more goes out

/**
 * A phone's battery (design D7): it knows its share and its charger, and no voltage. mv is 0, which the hub shows as
 * not measured; what needs a sense divider, a load or a gate is unsupported.
 */
class HostBattery final : public cap::Battery
{
public:
    static constexpr uint8_t kLowPercent = 20;
    static constexpr uint8_t kCriticalPercent = 10;

    std::expected<cap::BatteryReadResult, Err> read() override
    {
        cap::BatteryReadResult r{};
        r.percent = percent_;
        r.charger = charger_;
        r.level = level_;
        return r;
    }
    std::expected<cap::BatteryCalibrateResult, Err> calibrate(const cap::BatteryCalibrateArgs &) override
    {
        return std::unexpected(Err::unsupported);
    }
    Status reset_calibration() override { return std::unexpected(Err::unsupported); }
    Status load(const cap::BatteryLoadArgs &) override { return std::unexpected(Err::unsupported); }
    Status gate(const cap::BatteryGateArgs &) override { return std::unexpected(Err::unsupported); }
#if FR_TEST_HOOKS
    Status inject(const cap::BatteryInjectArgs &) override { return std::unexpected(Err::unsupported); }
#endif
    uint16_t mv() const override { return 0; }
    uint8_t percent() const override { return percent_; }
    cap::BatteryChargerMode charger() const override { return charger_; }
    cap::BatteryCellLevel level() const override { return level_; }
    bool load_on() const override { return false; }
    bool gate_open() const override { return false; }
    cap::BatteryTraits traits() const override { return {}; }

    /** The first values, before the node is attached: HELLO's report_all() sends them. */
    void start_with(uint8_t percent, cap::BatteryChargerMode charger)
    {
        percent_ = percent;
        charger_ = charger;
        level_ = level_of(percent);
    }
    /** The values now: what changed is reported, and its event emitted. The node's thread. */
    void set(uint8_t percent, cap::BatteryChargerMode charger)
    {
        const cap::BatteryCellLevel level = level_of(percent);
        if (percent != percent_) {
            percent_ = percent;
            report_percent(percent_);
        }
        if (charger != charger_) {
            charger_ = charger;
            report_charger(charger_);
            emit_charge({charger_, 0});
        }
        if (level != level_) {
            level_ = level;
            report_level(level_);
            emit_level_change({level_, 0});
        }
    }

private:
    static cap::BatteryCellLevel level_of(uint8_t percent)
    {
        return percent <= kCriticalPercent ? cap::BatteryCellLevel::critical
               : percent <= kLowPercent    ? cap::BatteryCellLevel::low
                                           : cap::BatteryCellLevel::ok;
    }

    uint8_t percent_ = 0;
    cap::BatteryChargerMode charger_ = cap::BatteryChargerMode::none;
    cap::BatteryCellLevel level_ = cap::BatteryCellLevel::ok;
};

cap::BatteryChargerMode charger_of(fr_node_charger c)
{
    switch (c) {
    case FR_NODE_CHARGER_UNPLUGGED:
        return cap::BatteryChargerMode::unplugged;
    case FR_NODE_CHARGER_CHARGING:
        return cap::BatteryChargerMode::charging;
    case FR_NODE_CHARGER_CHARGED:
        return cap::BatteryChargerMode::charged;
    case FR_NODE_CHARGER_UNKNOWN:
        break;
    }
    return cap::BatteryChargerMode::none;
}

/** One instrument of the program: what it is, and the driver that stands for it (one of them), for as long as the node is. */
struct Instrument {
    fr_node_kind kind{};
    std::string name;
    cap::CameraConfig camera{};
    cap::AudioInConfig mic{};
    cap::SensorConfig sensor{};
    std::unique_ptr<embed::HostCamera> cam;
    std::unique_ptr<embed::HostMic> sound;
    std::unique_ptr<embed::HostButton> button;
    std::unique_ptr<embed::HostSensor> sense;
    std::unique_ptr<embed::HostLamp> lamp;
    std::unique_ptr<embed::HostVibration> vibration;
    std::unique_ptr<embed::HostScreen> screen;

    /** `f` with the driver it has. */
    template <class F>
    decltype(auto) with(F &&f)
    {
        return cam      ? f(*cam)
               : sound  ? f(*sound)
               : button ? f(*button)
               : sense  ? f(*sense)
               : lamp   ? f(*lamp)
               : screen ? f(*screen)
                        : f(*vibration);
    }
    embed::Switches &switches()
    {
        return with([](auto &d) -> embed::Switches & { return d.switches; });
    }
};

hal::Access access_of(fr_node_access a)
{
    return a == FR_NODE_OFF ? hal::Access::off : a == FR_NODE_TAKEN ? hal::Access::taken : hal::Access::open;
}

/** The size as fr.camera has it (the same numbers), `otherwise` for 0; false for one that fr_node.h does not name. */
bool size_of(fr_node_size s, cap::CameraFrameSize otherwise, cap::CameraFrameSize &out)
{
    out = s == 0 ? otherwise : static_cast<cap::CameraFrameSize>(s);
    return s == 0 || s == FR_NODE_SIZE_VGA || s == FR_NODE_SIZE_HD || s == FR_NODE_SIZE_FHD;
}

bool name_ok(const std::string &s)
{
    static constexpr const char *kTaken[] = {"node", "battery", "ota", "diag"};
    return !s.empty() && s.size() <= 15 && s[0] >= 'a' && s[0] <= 'z' &&
           std::all_of(s.begin(), s.end(), [](char c) { return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_'; }) &&
           std::none_of(std::begin(kTaken), std::end(kTaken), [&s](const char *t) { return s == t; });
}

std::string text(const char *s)
{
    return s != nullptr ? s : "";
}

/** 12 hex digits of a locally administered unicast id; false for anything else. */
bool parse_id(const std::string &s, std::array<uint8_t, 6> &out)
{
    if (s.size() != 12) {
        return false;
    }
    for (size_t i = 0; i < 12; ++i) {
        const char c = s[i];
        const int v = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (v < 0) {
            return false;
        }
        out[i / 2] = static_cast<uint8_t>(i % 2 == 0 ? v << 4 : out[i / 2] | v);
    }
    return (out[0] & 0x03) == 0x02;
}

/** One node a process, as a chip has one: link_info() and hub_session() speak of the one there is. */
std::atomic<bool> g_taken{false};

}  // namespace

struct fr_node {
    fr_node_config cfg{};
    std::string dir, id, board, profile, alias, hub, hub_ip;
    std::array<uint8_t, 6> mac{};
    std::array<uint8_t, 8> fw_id{};
    std::vector<Instrument> instruments;
    std::atomic<bool> hot{false};
    std::thread thread;

    // Between the caller's threads and the node's.
    std::mutex mu;
    posix::Runner *runner = nullptr;  // the boot that runs now
    bool stopping = false;
    uint8_t percent = 0;
    cap::BatteryChargerMode charger = cap::BatteryChargerMode::none;

    /** The table of the configuration; what is wrong with it, or nullptr. */
    const char *take_instruments(const fr_node_config &c);

    /** The program changed something for the node's thread: a loop turn now. */
    void wake()
    {
        const std::lock_guard lock(mu);
        if (runner != nullptr) {
            runner->wake();
        }
    }

    void log(const std::string &line) const
    {
        if (cfg.on_log != nullptr) {
            cfg.on_log(cfg.ctx, line.c_str());
        }
    }

    /** One boot of the node, on its thread: true when it is to start again (fr.node.reboot, fr.adopt). */
    bool boot(bool first);
    void run()
    {
        for (bool first = true; boot(first); first = false) {
            log("node: restarting");
        }
    }
};

namespace {

/** An instrument's service for one boot, on the program's driver. */
struct Service {
    std::unique_ptr<CameraService> camera;
    std::unique_ptr<AudioInService> mic;
    std::unique_ptr<ButtonService> button;
    std::unique_ptr<SensorService> sensor;
    std::unique_ptr<LedService> lamp;
    std::unique_ptr<HapticService> vibration;
    std::unique_ptr<embed::ScreenService> screen;
    bool lit_by_hub = false;  // the lamp shines, and a hub was there meanwhile

    explicit Service(Instrument &in)
    {
        if (in.cam) {
            camera = std::make_unique<CameraService>(*in.cam, nullptr, in.camera);
        } else if (in.sound) {
            mic = std::make_unique<AudioInService>(*in.sound, in.mic);
        } else if (in.button) {
            button = std::make_unique<ButtonService>(*in.button, cap::ButtonConfig{});
        } else if (in.sense) {
            sensor = std::make_unique<SensorService>(*in.sense, in.sensor);
        } else if (in.lamp) {
            lamp = std::make_unique<LedService>(*in.lamp, cap::LedConfig{});
        } else if (in.screen) {
            screen = std::make_unique<embed::ScreenService>(*in.screen);
        } else {
            vibration = std::make_unique<HapticService>(*in.vibration, cap::HapticConfig{});
        }
    }

    /** `f` with the service it has. */
    template <class F>
    decltype(auto) with(F &&f)
    {
        return camera   ? f(*camera)
               : mic    ? f(*mic)
               : button ? f(*button)
               : sensor ? f(*sensor)
               : lamp   ? f(*lamp)
               : screen ? f(*screen)
                        : f(*vibration);
    }

    cap::Capability &cap()
    {
        return with([](auto &s) -> cap::Capability & { return s; });
    }
    Status init(Core &core)
    {
        return with([&core](auto &s) { return s.init(core); });
    }
    /** What the program changed since the last turn. The node's thread. */
    void turn(Instrument &in, bool hot, TimeUs now)
    {
        if (button) {
            in.button->turn();
            return;
        }
        embed::Switches &s = in.switches();
        const bool access = s.access_new.exchange(false);
        const bool stop = s.stop.exchange(false);
        const auto tell = [access, stop](auto &service) {
            if (access) {
                service.access_changed();
            }
            if (stop) {
                service.stop_here();
            }
        };
        if (camera) {
            tell(*camera);
            camera->set_hot(hot);
        } else if (mic) {
            tell(*mic);
        } else if (sensor) {
            tell(*sensor);
        } else if (lamp) {
            if (access) {
                lamp->access_changed();
            }
            if (stop || hub_gone(now)) {
                lamp->put_out();
            }
        } else if (screen) {
            screen->turn(access);  // STOP is for what runs; what lies on a screen, the program takes away
        } else {
            if (access) {
                vibration->access_changed();
            }
            if (stop) {
                static_cast<void>(vibration->stop());
            }
        }
    }

private:
    /** The lamp shone while a hub was there, and nothing came from that hub for too long. */
    bool hub_gone(TimeUs now)
    {
        if (!lamp->lit()) {
            lit_by_hub = false;
            return false;
        }
        const net::LinkInfo li = core::link_info();
        lit_by_hub = lit_by_hub || li.hub_session;
        return lit_by_hub && now - li.hub_heard_at >= kLampHubSilentUs;
    }
};

/** Where the streams go: the hub of the node's connection, at the port the program was told. */
class Streams final : public stream::StreamHost
{
public:
    std::string id;
    uint16_t port = stream::kHubHttpPort;
    const net::Net *net = nullptr;
    const posix::TcpLink *tcp = nullptr;

    bool endpoint(stream::Endpoint &out) override
    {
        if (tcp == nullptr || !net->hub_link()) {
            return false;
        }
        out.ipv4 = tcp->hub_ipv4();
        out.port = port;
        return out.ipv4 != 0;
    }
    const char *device_id() const override { return id.c_str(); }
};

/** Everything one boot owns. On the heap: a phone's thread has half a megabyte of stack. */
struct Boot {
    explicit Boot(const std::string &dir)
        : ident(dir + "/node.ident"), dir_blob(dir + "/fr_dir.bin"), bind_blob(dir + "/fr_bind.bin"),
          stores(core, worker, dir_blob, bind_blob)
    {
    }
    posix::PosixCore core;
    posix::InlineWorker worker;
    posix::IdentityFile ident;
    posix::FileBlob dir_blob;
    posix::FileBlob bind_blob;
    core::NetStores stores;
    HostBattery battery;
    posix::UdpLink udp;
    std::vector<PortEntry> ports;
    std::unique_ptr<posix::Device> device;
    std::unique_ptr<net::Net> net;
    std::unique_ptr<posix::TcpLink> tcp;
    Streams streams;
    std::vector<Service> services;

    ~Boot()
    {
        if (!services.empty()) {
            audio::engine().stop();  // its threads use the services: they end first
            stream::set_stream_host(nullptr);
        }
    }
};

}  // namespace

bool fr_node::boot(bool first)
{
    const auto b = std::make_unique<Boot>(dir);
    posix::IdentityFile &ident = b->ident;
    if (!ident.load()) {
        log("node: cannot read " + ident.path() + "; starting it anew");
    }
    if (first) {
        // The hub's answer over what the last run kept, but for an alias the hub renamed since (fr.node.set_alias): the
        // higher revision is the newer name. Another `hub` voids a hub list pushed under the one before.
        const bool same = ident.addr == cfg.addr && ident.net == cfg.net;
        if (!same || cfg.alias_rev >= ident.alias_rev) {
            ident.alias = alias;
            ident.alias_rev = cfg.alias_rev;
        }
        ident.addr = cfg.addr;
        ident.net = cfg.net;
        if (ident.hub != hub) {
            ident.hub = hub;
            ident.set_hubs({});
        }
    }
    if (!ident.begin_boot(std::max<uint16_t>(cfg.epoch_floor, 1))) {
        // A boot epoch that is not on the disk could be used twice, and its frames dropped as duplicates (spec 05 §5.5).
        log("node: cannot write " + ident.path() + "; not started");
        return false;
    }

    b->ports.push_back({0, "node", nullptr, true});
    if (cfg.has_battery) {
        {
            const std::lock_guard lock(mu);
            b->battery.start_with(percent, charger);
        }
        b->ports.push_back({1, "battery", &b->battery, true});
    }
    for (size_t i = 0; i < instruments.size(); ++i) {
        Instrument &in = instruments[i];
        Service s(in);
        b->ports.push_back({static_cast<uint8_t>(kFirstInstrumentPort + i), in.name.c_str(), &s.cap(), true});
        b->services.push_back(std::move(s));
    }
    posix::NodeInfo info;
    info.mac = mac;
    info.chip = posix::kChipLinux;  // no ESP32: the registry shows no chip
    info.fw_id_prefix = fw_id;
    info.board = board;
    info.profile = profile;
    b->device = std::make_unique<posix::Device>(b->core, ident, info, b->ports);
    b->device->log = [this](const std::string &line) { log(line); };
    b->device->on_identify = [this] {
        if (cfg.on_identify != nullptr) {
            cfg.on_identify(cfg.ctx);
        }
    };
    b->net = std::make_unique<net::Net>(b->core, *b->device, net::Config{});
    net::Net &net = *b->net;
    b->device->set_net(net);
    net.attach_stores(b->stores.directory(), b->stores.bindings());
    for (PortEntry &p : b->ports) {
        p.cap->attach(p.port, p.name, net);
    }

    std::string host = hub;
    uint16_t port = kNodePort;
    if (const size_t colon = hub.rfind(':'); colon != std::string::npos) {
        host = hub.substr(0, colon);
        port = static_cast<uint16_t>(std::strtoul(hub.c_str() + colon + 1, nullptr, 10));
    }
    b->tcp = std::make_unique<posix::TcpLink>(b->core, host, port);
    b->tcp->set_fallback(hub_ip);
    b->tcp->bind(net, &b->udp);
    b->tcp->rx = [&net](std::span<const uint8_t> env) { net.receive(net::LinkKind::tcp, env); };
    b->tcp->log = [this](const std::string &line) { log(line); };
    net.attach(*b->tcp);
    net.attach(b->udp);

    if (!b->services.empty()) {
        b->streams.id = id;
        b->streams.port = cfg.http_port != 0 ? cfg.http_port : stream::kHubHttpPort;
        b->streams.net = &net;
        b->streams.tcp = b->tcp.get();
        stream::set_stream_host(&b->streams);
        for (size_t i = 0; i < b->services.size(); ++i) {
            if (!b->services[i].init(b->core)) {
                b->ports[b->ports.size() - b->services.size() + i].ok = false;  // its commands answer FAILED
                log("node: " + instruments[i].name + " did not start");
            }
        }
    }

    posix::Runner loop(b->core, b->worker, net, *b->device, *b->tcp);
    bool up = false;
    const auto link = [this, &up](bool now) {
        if (now != up) {
            up = now;
            if (cfg.on_link != nullptr) {
                cfg.on_link(cfg.ctx, up);
            }
        }
    };
    loop.each_turn = [this, &b, &net, &link] {
        b->stores.retry();
        if (cfg.has_battery) {
            uint8_t p = 0;
            cap::BatteryChargerMode c{};
            {
                const std::lock_guard lock(mu);
                p = percent;
                c = charger;
            }
            b->battery.set(p, c);
        }
        for (size_t i = 0; i < b->services.size(); ++i) {
            b->services[i].turn(instruments[i], hot.load(std::memory_order_relaxed), b->core.now());
        }
        link(net.hub_link());
    };
    {
        const std::lock_guard lock(mu);
        if (stopping) {
            return false;
        }
        runner = &loop;
    }
    const int code = loop.loop();
    {
        const std::lock_guard lock(mu);
        runner = nullptr;
    }
    link(false);
    if (!instruments.empty()) {
        audio::engine().stop();
        for (Instrument &in : instruments) {
            in.with([](auto &d) { d.boot_over(); });
        }
    }
    return code == posix::kExitRestart;
}

const char *fr_node::take_instruments(const fr_node_config &c)
{
    if (c.instrument_count > kInstrumentsMax || (c.instrument_count > 0 && c.instruments == nullptr)) {
        return "instruments: 14 at most";
    }
    size_t mics = 0;
    for (size_t i = 0; i < c.instrument_count; ++i) {
        const fr_node_instrument &from = c.instruments[i];
        Instrument in;
        in.kind = from.kind;
        in.name = text(from.name);
        if (!name_ok(in.name)) {
            return "instruments: a name is 1 to 15 of a-z, 0-9 and _, a letter first, and not node, battery, ota or diag";
        }
        if (std::any_of(instruments.begin(), instruments.end(), [&in](const Instrument &o) { return o.name == in.name; })) {
            return "instruments: two have one name";
        }
        if (from.kind == FR_NODE_CAMERA) {
            in.camera.sd = false;
            in.camera.adapt = true;
            if (!size_of(from.size, cap::CameraFrameSize::hd, in.camera.frame_size) ||
                !size_of(from.max_size, in.camera.frame_size, in.camera.max_frame_size) ||
                hal::frame_pixels(static_cast<hal::FrameSize>(in.camera.frame_size)) >
                    hal::frame_pixels(static_cast<hal::FrameSize>(in.camera.max_frame_size))) {
                return "instruments: a camera's size is not one, or above its max_size";
            }
            in.cam = std::make_unique<embed::HostCamera>();
            in.cam->on_wish = [this, i](const fr_node_camera_wish &w) {
                if (cfg.on_camera != nullptr) {
                    cfg.on_camera(cfg.ctx, i, &w);
                }
            };
        } else if (from.kind == FR_NODE_MICROPHONE) {
            in.mic.sample_hz = from.sample_hz != 0 ? from.sample_hz : 48000;
            const uint32_t max = from.max_sample_hz != 0 ? from.max_sample_hz : in.mic.sample_hz;
            if (!hal::is_audio_rate(in.mic.sample_hz) || !hal::is_audio_rate(max) || in.mic.sample_hz > max) {
                return "instruments: a microphone's rate is not one, or above its max_sample_hz";
            }
            if (++mics > kMicsMax) {
                return "instruments: 2 microphones at most";
            }
            in.sound = std::make_unique<embed::HostMic>(max);
            in.sound->on_rate = [this, i](uint32_t hz) {
                if (cfg.on_microphone != nullptr) {
                    cfg.on_microphone(cfg.ctx, i, hz);
                }
            };
        } else if (from.kind == FR_NODE_BUTTON) {
            in.button = std::make_unique<embed::HostButton>();
        } else if (from.kind == FR_NODE_SENSOR) {
            std::vector<std::pair<std::string, hal::Quantity>> channels;
            size_t names = 0;
            for (size_t k = 0; from.channels != nullptr && k < from.channel_count && k <= hal::kSensorChannelsMax; ++k) {
                const std::string name = text(from.channels[k].name);
                const bool twice = std::any_of(channels.begin(), channels.end(), [&name](const auto &c) { return c.first == name; });
                if (!name_ok(name) || twice || from.channels[k].quantity < 0 || from.channels[k].quantity >= hal::kQuantities) {
                    return "instruments: a sensor's channel has a name of its own, as an instrument has, and a quantity";
                }
                channels.emplace_back(name, static_cast<hal::Quantity>(from.channels[k].quantity));
                names += name.size() + 1;
            }
            if (channels.empty() || channels.size() > hal::kSensorChannelsMax || names > 128) {
                return "instruments: a sensor has 1 to 16 channels, their names 127 bytes at most";
            }
            const uint16_t max = std::max<uint16_t>(from.max_rate_hz, 1);
            in.sensor.rate_hz = std::min<uint16_t>(from.rate_hz != 0 ? from.rate_hz : in.sensor.rate_hz, max);
            in.sensor.idle_ms = from.quiet ? 0 : in.sensor.idle_ms;
            in.sense = std::make_unique<embed::HostSensor>(std::move(channels), max);
            in.sense->on_wish = [this, i](const fr_node_sensor_wish &w) {
                if (cfg.on_sensor != nullptr) {
                    cfg.on_sensor(cfg.ctx, i, &w);
                }
            };
        } else if (from.kind == FR_NODE_LAMP) {
            in.lamp = std::make_unique<embed::HostLamp>();
            in.lamp->on_shine = [this, i](uint8_t brightness) {
                if (cfg.on_lamp != nullptr) {
                    cfg.on_lamp(cfg.ctx, i, brightness);
                }
            };
        } else if (from.kind == FR_NODE_VIBRATION) {
            in.vibration = std::make_unique<embed::HostVibration>();
            in.vibration->on_vibrate = [this, i](uint8_t level, uint32_t ms) {
                if (cfg.on_vibration != nullptr) {
                    cfg.on_vibration(cfg.ctx, i, level, ms);
                }
            };
        } else if (from.kind == FR_NODE_SCREEN) {
            if (std::any_of(instruments.begin(), instruments.end(), [](const Instrument &o) { return o.screen != nullptr; })) {
                return "instruments: 1 screen at most";
            }
            if (from.width == 0 || from.height == 0) {
                return "instruments: a screen has a width and a height";
            }
            in.screen = std::make_unique<embed::HostScreen>(from.width, from.height);
            if (c.on_show != nullptr) {
                in.screen->on_show = [this, i](const fr_node_show &s) { cfg.on_show(cfg.ctx, i, &s); };
            }
            if (c.on_brightness != nullptr) {
                in.screen->on_brightness = [this, i](uint8_t level) { cfg.on_brightness(cfg.ctx, i, level); };
            }
        } else {
            return "instruments: not a camera, a microphone, a button, a sensor, a lamp, a vibration or a screen";
        }
        in.switches().access.store(access_of(from.access));
        instruments.push_back(std::move(in));
    }
    return nullptr;
}

extern "C" fr_node *fr_node_start(const fr_node_config *config)
{
    auto n = std::make_unique<fr_node>();
    n->cfg = *config;
    n->dir = text(config->data_dir);
    n->board = text(config->board);
    n->profile = text(config->profile);
    n->alias = text(config->alias);
    n->hub = text(config->hub);
    n->hub_ip = text(config->hub_ip);
    n->percent = std::min<uint8_t>(config->battery_percent, 100);
    n->charger = charger_of(config->battery_charger);

    const char *wrong = nullptr;
    if (n->dir.empty()) {
        wrong = "data_dir is missing";
    } else if (!parse_id(text(config->device_id), n->mac)) {
        wrong = "device_id is not 12 hex digits with 2, 6, a or e as the second one";
    } else if (n->board.empty() || n->profile.empty()) {
        wrong = "board or profile is missing";
    } else if (config->addr == 0 || config->addr >= 0xF000) {
        wrong = "addr is not a device's address";
    } else if (n->alias.empty() || n->alias.size() > net::Identity::kAliasMax) {
        wrong = "alias is missing or too long";
    } else if (!net::hub_host_valid(n->hub, true) || !net::hub_ip_valid(n->hub_ip)) {
        wrong = "hub is not host or host:port, or hub_ip is not an IPv4 address";
    } else {
        wrong = n->take_instruments(*config);
    }
    if (wrong != nullptr) {
        n->log(std::string("node: not started: ") + wrong);
        return nullptr;
    }
    std::error_code ec;
    std::filesystem::create_directories(n->dir, ec);
    if (ec) {
        n->log("node: not started: cannot make " + n->dir + ": " + ec.message());
        return nullptr;
    }
    char id[13];
    std::snprintf(id, sizeof(id), "%02x%02x%02x%02x%02x%02x", n->mac[0], n->mac[1], n->mac[2], n->mac[3], n->mac[4], n->mac[5]);
    n->id = id;
    // The firmware id a chip takes from its image: which app (4 letters of the profile) and a hash of its version.
    std::memcpy(n->fw_id.data(), n->profile.data(), std::min<size_t>(n->profile.size(), 4));
    const uint32_t v = wire::fnv1a32(text(config->version));
    for (size_t i = 0; i < 4; ++i) {
        n->fw_id[4 + i] = static_cast<uint8_t>(v >> (24 - 8 * i));
    }
    if (g_taken.exchange(true)) {
        n->log("node: not started: this process has a node already");
        return nullptr;
    }
    fr_node *out = n.release();
    // What the caller's strings pointed to is theirs again.
    out->cfg.data_dir = out->cfg.device_id = out->cfg.board = out->cfg.profile = out->cfg.version = nullptr;
    out->cfg.alias = out->cfg.hub = out->cfg.hub_ip = nullptr;
    out->cfg.instruments = nullptr;
    out->thread = std::thread([out] { out->run(); });
    return out;
}

extern "C" void fr_node_set_battery(fr_node *node, uint8_t percent, fr_node_charger charger)
{
    if (node == nullptr) {
        return;
    }
    const std::lock_guard lock(node->mu);
    node->percent = std::min<uint8_t>(percent, 100);
    node->charger = charger_of(charger);
    if (node->runner != nullptr) {
        node->runner->wake();
    }
}

extern "C" bool fr_node_give_picture(fr_node *node, size_t instrument, const uint8_t *jpeg, size_t length, uint32_t age_us)
{
    return node != nullptr && instrument < node->instruments.size() && node->instruments[instrument].cam &&
           node->instruments[instrument].cam->give(jpeg, length, age_us);
}

extern "C" bool fr_node_give_sound(fr_node *node, size_t instrument, const int16_t *samples, size_t count)
{
    return node != nullptr && instrument < node->instruments.size() && node->instruments[instrument].sound &&
           node->instruments[instrument].sound->give(samples, count);
}

extern "C" bool fr_node_give_sample(fr_node *node, size_t instrument, const int32_t *values, size_t count, uint32_t age_us)
{
    return node != nullptr && instrument < node->instruments.size() && node->instruments[instrument].sense &&
           node->instruments[instrument].sense->give(values, count, age_us);
}

extern "C" void fr_node_set_pressed(fr_node *node, size_t instrument, bool pressed)
{
    if (node != nullptr && instrument < node->instruments.size() && node->instruments[instrument].button) {
        node->instruments[instrument].button->set(pressed);
        node->wake();
    }
}

extern "C" void fr_node_showed(fr_node *node, size_t instrument, uint32_t ref, fr_node_showed_how how)
{
    if (node != nullptr && instrument < node->instruments.size() && node->instruments[instrument].screen &&
        node->instruments[instrument].screen->answer(ref, how)) {
        node->wake();
    }
}

extern "C" void fr_node_set_showing(fr_node *node, size_t instrument, fr_node_show_what what, const char *words)
{
    if (node != nullptr && instrument < node->instruments.size() && node->instruments[instrument].screen &&
        node->instruments[instrument].screen->set(what, words)) {
        node->wake();
    }
}

extern "C" void fr_node_set_access(fr_node *node, size_t instrument, fr_node_access access)
{
    if (node == nullptr || instrument >= node->instruments.size()) {
        return;
    }
    embed::Switches &s = node->instruments[instrument].switches();
    if (s.access.exchange(access_of(access)) != access_of(access)) {
        s.access_new.store(true);
        node->wake();
    }
}

extern "C" void fr_node_stop_stream(fr_node *node, size_t instrument)
{
    if (node != nullptr && instrument < node->instruments.size()) {
        node->instruments[instrument].switches().stop.store(true);
        node->wake();
    }
}

extern "C" void fr_node_set_hot(fr_node *node, bool hot)
{
    if (node != nullptr && node->hot.exchange(hot) != hot) {
        node->wake();
    }
}

extern "C" void fr_node_stop(fr_node *node, fr_node_bye why)
{
    if (node == nullptr) {
        return;
    }
    {
        const std::lock_guard lock(node->mu);
        node->stopping = true;
        if (node->runner != nullptr) {
            node->runner->request_stop(static_cast<uint8_t>(why));
        }
    }
    node->thread.join();
    delete node;
    g_taken.store(false);
}
