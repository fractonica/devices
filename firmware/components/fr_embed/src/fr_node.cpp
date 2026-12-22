// The node runtime inside another program, behind fr_node.h (design unify-u1-stage3 D8): fr_posix's core, links,
// Device and loop on one thread, `node` on port 0 and, when the program has one, `battery` on port 1. What a Linux
// node's main() does, without its process: no signal handler, no exit code, a restart in place.
#include "fr_node.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "battery.hpp"  // generated fr::cap::Battery
#include "fr/core/node_net.hpp"
#include "fr/core/port.hpp"
#include "fr/hash.hpp"
#include "fr/net/net.hpp"
#include "fr/posix/core.hpp"
#include "fr/posix/device.hpp"
#include "fr/posix/links.hpp"
#include "fr/posix/runner.hpp"
#include "fr/posix/store.hpp"

namespace {

using namespace fr;

constexpr uint16_t kNodePort = 7421;  // spec 05 §5.12.1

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
    std::string dir, board, profile, alias, hub, hub_ip;
    std::array<uint8_t, 6> mac{};
    std::array<uint8_t, 8> fw_id{};
    std::thread thread;

    // Between the caller's threads and the node's.
    std::mutex mu;
    posix::Runner *runner = nullptr;  // the boot that runs now
    bool stopping = false;
    uint8_t percent = 0;
    cap::BatteryChargerMode charger = cap::BatteryChargerMode::none;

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
    return code == posix::kExitRestart;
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
