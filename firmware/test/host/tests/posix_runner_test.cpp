// The POSIX runtime's loop and Device on this machine (fr_posix/src/runner.cpp, device.cpp; design unify-u1-stage3 D8):
// a program that is more than its node runs Runner::loop() on a thread of its own and ends it from another one, with
// the BYE it chose; fr.node.reboot ends it with kExitRestart. Against a small hub on loopback (mini_hub.hpp), on the
// wall clock. What an app (fr_embed) and a Linux node (Runner::run() adds the signals) both stand on.
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <filesystem>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "fr/posix/device.hpp"
#include "fr/posix/runner.hpp"
#include "tests/mini_hub.hpp"

namespace {

using fr::TimeUs;

/** One node: the pieces a program puts together, on the heap of the test. */
struct Node {
    explicit Node(uint16_t hub_port)
        : dir(make_dir()), ident(dir + "/node.ident"), ports{{0, "node", nullptr, true}},
          device(core, ident, info(), ports), net(core, device, frt::test_config()), tcp(core, "127.0.0.1", hub_port),
          runner(core, worker, net, device, tcp)
    {
        signal(SIGPIPE, SIG_IGN);
        ident.addr = 0x0005;
        ident.net = 0x00AB;
        ident.alias = "app";
        ident.begin_boot();
        device.set_net(net);
        ports[0].cap->attach(0, "node", net);
        tcp.bind(net, &udp);
        tcp.rx = [this](std::span<const uint8_t> env) { net.receive(fr::net::LinkKind::tcp, env); };
        net.attach(tcp);
        net.attach(udp);
    }
    ~Node() { std::filesystem::remove_all(dir); }

    static std::string make_dir()
    {
        std::string t = (std::filesystem::temp_directory_path() / "fr-runner-XXXXXX").string();
        return ::mkdtemp(t.data());
    }
    static fr::posix::NodeInfo info()
    {
        fr::posix::NodeInfo i;
        i.mac = {0x02, 0, 0, 0, 0, 5};
        i.board = "test-host";
        i.profile = "runner";
        return i;
    }

    std::string dir;
    fr::posix::PosixCore core;
    fr::posix::InlineWorker worker;
    fr::posix::IdentityFile ident;
    std::vector<fr::PortEntry> ports;
    fr::posix::Device device;
    fr::net::Net net;
    fr::posix::UdpLink udp;
    fr::posix::TcpLink tcp;
    fr::posix::Runner runner;
};

/** The hub's side of the wall clock until `done`, or false after `ms`. */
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

}  // namespace

TEST(posix_runner_stops_from_another_thread_with_the_bye_asked_for)
{
    for (const uint8_t reason : {fr::net::kByeSleep, fr::net::kByeShutdown}) {
        frt::MiniHub hub(0x0005, 0x00AB, 7);
        REQUIRE(hub.start());
        Node n(hub.port());
        CHECK(fr::posix::Device::current() == &n.device);
        std::atomic<int> code{-1};
        std::atomic<bool> up{false};
        n.runner.each_turn = [&n, &up] { up.store(n.net.hub_link()); };
        std::thread loop([&] { code.store(n.runner.loop()); });
        CHECK(serve(hub, 3000, [&] { return up.load(); }));
        const auto t0 = std::chrono::steady_clock::now();
        n.runner.request_stop(reason);
        CHECK(serve(hub, 2000, [&] { return code.load() != -1; }));
        loop.join();
        CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::milliseconds(1000));
        CHECK_EQ(code.load(), 0);
        serve(hub, 100, [&] { return !hub.byes.empty(); });
        CHECK_EQ(hub.byes.size(), size_t{1});
        CHECK_EQ(hub.byes.empty() ? 0xFF : hub.byes[0], reason);
    }
    CHECK(fr::posix::Device::current() == nullptr);  // the last node is gone
}

TEST(posix_runner_stops_without_a_hub_and_restarts_when_asked)
{
    frt::MiniHub hub(0x0005, 0x00AB, 7);
    REQUIRE(hub.start());
    const uint16_t port = hub.port();
    hub.stop();
    {
        // Nobody there: nothing to say goodbye to, so the stop waits for nothing.
        Node n(port);
        std::thread loop([&] { n.runner.loop(); });
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        const auto t0 = std::chrono::steady_clock::now();
        n.runner.request_stop();
        loop.join();
        CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::milliseconds(150));
    }
    REQUIRE(hub.start(port));
    Node n(port);
    std::atomic<int> code{-1};
    std::thread loop([&] { code.store(n.runner.loop()); });
    CHECK(serve(hub, 5000, [&] { return hub.welcomed == 1; }));
    n.core.post([&n] { static_cast<void>(n.device.node_cap().reboot({})); });
    CHECK(serve(hub, 3000, [&] { return code.load() != -1; }));
    loop.join();
    CHECK_EQ(code.load(), fr::posix::kExitRestart);
    serve(hub, 100, [&] { return !hub.byes.empty(); });
    CHECK_EQ(hub.byes.empty() ? 0xFF : hub.byes[0], fr::net::kByeReboot);
}

TEST(posix_node_probes_udp_on_the_hubs_port)
{
    // The hub's address is known only once TCP connects, so Net must hear then that UDP is up; else every frame goes
    // over TCP and the hub warns of a firewall there is not (udp_blocked).
    frt::MiniHub hub(0x0005, 0x00AB, 7);
    REQUIRE(hub.start());
    Node n(hub.port());
    std::thread loop([&] { n.runner.loop(); });
    CHECK(serve(hub, 5000, [&] { return hub.udp_heartbeats > 0; }));
    n.runner.request_stop();
    loop.join();
}
