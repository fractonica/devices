// The node inside another program (fr_embed, design unify-u1-stage3 D8) through its C interface, against a small hub on
// loopback: what it refuses to start with, one node a process, the link callback, the battery from another thread, the
// BYE of each stop, and the boot counter and alias it keeps between starts. The Swift side of the same interface runs
// against a real hub in packages/hub/test/embed-node.test.ts.
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "fr/posix/store.hpp"
#include "fr_node.h"
#include "tests/mini_hub.hpp"

namespace {

/** The program around a node: its folder and what the callbacks said. */
struct App {
    explicit App(uint16_t port) : hub("127.0.0.1:" + std::to_string(port))
    {
        std::string t = (std::filesystem::temp_directory_path() / "fr-embed-XXXXXX").string();
        root = ::mkdtemp(t.data());
        dir = root + "/a/node";  // made by the node, its parent too
    }
    ~App() { std::filesystem::remove_all(root); }

    fr_node_config config()
    {
        fr_node_config c{};
        c.data_dir = dir.c_str();
        c.device_id = "02A0b1c2d3e4";
        c.board = "test-host";
        c.profile = "embed";
        c.version = "1.2 (3)";
        c.addr = 0x0005;
        c.net = 0x00AB;
        c.alias = "pocket";
        c.alias_rev = 1;
        c.epoch_floor = 40;
        c.hub = hub.c_str();
        c.has_battery = true;
        c.battery_percent = 80;
        c.battery_charger = FR_NODE_CHARGER_CHARGING;
        c.ctx = this;
        c.on_link = [](void *ctx, bool up) { static_cast<App *>(ctx)->links += up ? 1 : -1; };
        c.on_log = [](void *ctx, const char *line) {
            App *a = static_cast<App *>(ctx);
            const std::lock_guard lock(a->mu);
            a->log += std::string(line) + "\n";
        };
        return c;
    }
    bool said(const std::string &part)
    {
        const std::lock_guard lock(mu);
        return log.find(part) != std::string::npos;
    }

    std::string root, dir, hub;
    std::mutex mu;
    std::string log;
    std::atomic<int> links{0};
};

template <class Done>
bool serve(frt::MiniHub &hub, int ms, Done done)
{
    const auto t0 = std::chrono::steady_clock::now();
    for (;;) {
        const auto t = std::chrono::steady_clock::now() - t0;
        hub.poll(std::chrono::duration_cast<std::chrono::microseconds>(t).count() + 1);
        if (done()) {
            return true;
        }
        if (t > std::chrono::milliseconds(ms)) {
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
}

/** fr_node_stop() while the hub goes on reading. */
void stop(frt::MiniHub &hub, fr_node *n, fr_node_bye why)
{
    std::atomic<bool> done{false};
    std::thread t([&] {
        fr_node_stop(n, why);
        done.store(true);
    });
    CHECK(serve(hub, 2000, [&] { return done.load(); }));
    t.join();
    serve(hub, 50, [] { return false; });
}

}  // namespace

TEST(embed_node_refuses_what_cannot_be_a_node)
{
    App a(1);
    const auto refused = [&a](auto change, const char *says) {
        fr_node_config c = a.config();
        change(c);
        a.log.clear();
        CHECK(fr_node_start(&c) == nullptr);
        CHECK(a.said(says));
    };
    refused([](fr_node_config &c) { c.data_dir = nullptr; }, "data_dir");
    refused([](fr_node_config &c) { c.device_id = "a0b1c2d3e4f5"; }, "device_id");  // a factory MAC
    refused([](fr_node_config &c) { c.device_id = "03a0b1c2d3e4"; }, "device_id");  // a group address
    refused([](fr_node_config &c) { c.device_id = "02a0b1c2d3"; }, "device_id");
    refused([](fr_node_config &c) { c.device_id = nullptr; }, "device_id");
    refused([](fr_node_config &c) { c.profile = ""; }, "profile");
    refused([](fr_node_config &c) { c.addr = 0; }, "addr");
    refused([](fr_node_config &c) { c.addr = 0xFFFE; }, "addr");
    refused([](fr_node_config &c) { c.alias = "a-name-that-is-longer-than-31-chars"; }, "alias");
    refused([](fr_node_config &c) { c.hub = nullptr; }, "hub");
    refused([](fr_node_config &c) { c.hub = "http://hub.local:7421"; }, "hub");
    refused([](fr_node_config &c) { c.hub_ip = "hub.local"; }, "hub_ip");
    CHECK(!std::filesystem::exists(a.dir));
    // Nothing to do with no node.
    fr_node_set_battery(nullptr, 50, FR_NODE_CHARGER_UNKNOWN);
    fr_node_stop(nullptr, FR_NODE_BYE_SHUTDOWN);
}

TEST(embed_node_joins_leaves_and_comes_back)
{
    frt::MiniHub hub(0x0005, 0x00AB, 7);
    REQUIRE(hub.start());
    App a(hub.port());
    fr_node_config c = a.config();
    fr_node *n = fr_node_start(&c);
    REQUIRE(n != nullptr);
    CHECK(serve(hub, 3000, [&] { return a.links.load() == 1; }));

    // One a process.
    CHECK(fr_node_start(&c) == nullptr);
    CHECK(a.said("has a node already"));

    // From two other threads at once, while it runs.
    std::thread t1([n] {
        for (int i = 0; i < 200; ++i) {
            fr_node_set_battery(n, static_cast<uint8_t>(i % 101), FR_NODE_CHARGER_UNPLUGGED);
        }
    });
    std::thread t2([n] {
        for (int i = 0; i < 200; ++i) {
            fr_node_set_battery(n, 255, FR_NODE_CHARGER_CHARGED);
        }
    });
    serve(hub, 100, [] { return false; });
    t1.join();
    t2.join();

    stop(hub, n, FR_NODE_BYE_SLEEP);
    CHECK_EQ(a.links.load(), 0);
    CHECK_EQ(hub.byes.size(), size_t{1});
    CHECK_EQ(hub.byes.empty() ? 0xFF : hub.byes[0], fr::net::kByeSleep);
    fr::posix::IdentityFile kept(a.dir + "/node.ident");
    REQUIRE(kept.load());
    CHECK_EQ(kept.epoch, 40);  // the floor
    CHECK_EQ(kept.alias, std::string("pocket"));
    CHECK_EQ(kept.hub, a.hub);

    // While it slept the owner renamed it, and it had heard so before: the higher revision stands. A new start is a new
    // boot whatever the floor says.
    kept.alias = "studio";
    kept.alias_rev = 5;
    REQUIRE(kept.save());
    n = fr_node_start(&c);
    REQUIRE(n != nullptr);
    CHECK(serve(hub, 3000, [&] { return a.links.load() == 1; }));
    stop(hub, n, FR_NODE_BYE_SHUTDOWN);
    CHECK_EQ(hub.byes.empty() ? 0xFF : hub.byes.back(), fr::net::kByeShutdown);
    REQUIRE(kept.load());
    CHECK_EQ(kept.epoch, 41);
    CHECK_EQ(kept.alias, std::string("studio"));

    // Another address is another identity: what the hub answered counts.
    c.addr = 0x0006;
    n = fr_node_start(&c);
    REQUIRE(n != nullptr);
    fr_node_stop(n, FR_NODE_BYE_SHUTDOWN);
    REQUIRE(kept.load());
    CHECK_EQ(kept.addr, 6);
    CHECK_EQ(kept.alias, std::string("pocket"));
}
