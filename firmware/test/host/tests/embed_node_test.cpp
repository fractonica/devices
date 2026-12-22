// The node inside another program (fr_embed, design unify-u1-stage3 D8) through its C interface, against a small hub on
// loopback: what it refuses to start with, one node a process, the link callback, the battery from another thread, the
// BYE of each stop, and the boot counter and alias it keeps between starts. The Swift side of the same interface runs
// against a real hub in packages/hub/test/embed-node.test.ts. The program's cameras and microphone (design phone-p1 D3):
// the table it may give, and streams started by the hub's commands, on the node's own threads.
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <array>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "audio_in.hpp"
#include "camera.hpp"
#include "fr/audio/engine.hpp"
#include "fr/posix/store.hpp"
#include "fr_node.h"
#include "tests/camera_fakes.hpp"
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

/** The hub's stream port: every POST's head and its chunks, one thread a connection; a 200 at the end. */
class StreamPort
{
public:
    struct Post {
        std::string head;
        std::vector<std::string> chunks;
        bool ended = false;  // the zero-length chunk came
        bool closed = false;
    };
    StreamPort()
    {
        fd_ = ::socket(AF_INET, SOCK_STREAM, 0);
        sockaddr_in a{};
        a.sin_family = AF_INET;
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        socklen_t len = sizeof(a);
        if (::bind(fd_, reinterpret_cast<sockaddr *>(&a), sizeof(a)) == 0 && ::listen(fd_, 8) == 0 &&
            ::getsockname(fd_, reinterpret_cast<sockaddr *>(&a), &len) == 0) {
            port = ntohs(a.sin_port);
        }
        accept_ = std::thread([this] {
            for (;;) {
                const int c = ::accept(fd_, nullptr, nullptr);
                if (c < 0 || over_) {
                    ::close(c);
                    return;
                }
                size_t i = 0;
                {
                    const std::lock_guard g(m_);
                    i = posts_.size();
                    posts_.emplace_back();
                }
                conns_.emplace_back([this, c, i] { serve(c, i); });
            }
        });
    }
    ~StreamPort()
    {
        over_ = true;
        const int c = ::socket(AF_INET, SOCK_STREAM, 0);  // wakes accept()
        sockaddr_in a{};
        a.sin_family = AF_INET;
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        a.sin_port = htons(port);
        ::connect(c, reinterpret_cast<const sockaddr *>(&a), sizeof(a));
        accept_.join();
        ::close(c);
        for (std::thread &t : conns_) {
            t.join();
        }
        ::close(fd_);
    }
    Post post(size_t i) const
    {
        const std::lock_guard g(m_);
        return i < posts_.size() ? posts_[i] : Post{};
    }
    uint16_t port = 0;

private:
    void serve(int c, size_t i)
    {
        std::string buf;
        char tmp[16384];
        const auto need = [&](auto enough) {
            while (!enough()) {
                const ssize_t n = ::recv(c, tmp, sizeof(tmp), 0);
                if (n <= 0) {
                    return false;
                }
                buf.append(tmp, static_cast<size_t>(n));
            }
            return true;
        };
        const auto line = [&](const char *end) {
            std::string out;
            if (need([&] { return buf.find(end) != std::string::npos; })) {
                const size_t at = buf.find(end);
                out = buf.substr(0, at);
                buf.erase(0, at + std::strlen(end));
            }
            return out;
        };
        const std::string head = line("\r\n\r\n");
        {
            const std::lock_guard g(m_);
            posts_[i].head = head;
        }
        for (;;) {
            const std::string size = line("\r\n");
            const size_t len = size.empty() ? 0 : std::strtoul(size.c_str(), nullptr, 16);
            if (size.empty() || !need([&] { return buf.size() >= len + 2; })) {
                break;
            }
            const std::lock_guard g(m_);
            if (len == 0) {
                posts_[i].ended = true;
                const std::string ok = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}";
                ::send(c, ok.data(), ok.size(), 0);
                break;
            }
            posts_[i].chunks.push_back(buf.substr(0, len));
            buf.erase(0, len + 2);
        }
        ::close(c);
        const std::lock_guard g(m_);
        posts_[i].closed = true;
    }

    int fd_ = -1;
    std::atomic<bool> over_{false};
    std::thread accept_;
    std::vector<std::thread> conns_;
    mutable std::mutex m_;
    std::vector<Post> posts_;
};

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

TEST(embed_node_refuses_a_table_that_is_none)
{
    App a(1);
    const auto says = [&a](const char *what, std::vector<fr_node_instrument> table) {
        fr_node_config c = a.config();
        c.instruments = table.data();
        c.instrument_count = table.size();
        a.log.clear();
        CHECK(fr_node_start(&c) == nullptr);
        CHECK(a.said(what));
    };
    const auto camera = [](const char *name, int size = 0, int max = 0) {
        return fr_node_instrument{FR_NODE_CAMERA, name, FR_NODE_OPEN, static_cast<fr_node_size>(size), static_cast<fr_node_size>(max), 0, 0};
    };
    const auto mic = [](const char *name, uint32_t hz = 0, uint32_t max = 0) {
        return fr_node_instrument{FR_NODE_MICROPHONE, name, FR_NODE_OPEN, {}, {}, hz, max};
    };
    says("a name is", {camera("Back")});
    says("a name is", {camera("")});
    says("a name is", {camera(nullptr)});
    says("a name is", {camera("battery")});
    says("a name is", {camera("a_name_longer_than_15")});
    says("two have one name", {camera("back"), mic("back")});
    says("a camera's size", {camera("back", 3)});
    says("a camera's size", {camera("back", FR_NODE_SIZE_FHD, FR_NODE_SIZE_HD)});
    says("a microphone's rate", {mic("mic", 44000)});
    says("a microphone's rate", {mic("mic", 48000, 16000)});
    says("2 microphones", {mic("a"), mic("b"), mic("c")});
    says("neither", {fr_node_instrument{static_cast<fr_node_kind>(0), "x", FR_NODE_OPEN, {}, {}, 0, 0}});
    says("8 at most", {camera("a"), camera("b"), camera("c"), camera("d"), camera("e"), camera("f"), camera("g"), camera("h"), camera("i")});
    CHECK(!fr_node_give_picture(nullptr, 0, nullptr, 0, 0));
    CHECK(!fr_node_give_sound(nullptr, 0, nullptr, 0));
    fr_node_set_access(nullptr, 0, FR_NODE_OFF);
    fr_node_stop_stream(nullptr, 0);
    fr_node_set_hot(nullptr, true);
}

namespace {

/** A program with two cameras and a microphone: a thread that films and records whenever it is asked to. */
struct Studio : App {
    explicit Studio(uint16_t hub_port) : App(hub_port)
    {
        table[0] = {FR_NODE_CAMERA, "back", FR_NODE_OPEN, {}, {}, 0, 0};
        table[1] = {FR_NODE_CAMERA, "front", FR_NODE_OFF, {}, {}, 0, 0};
        table[2] = {FR_NODE_MICROPHONE, "mic", FR_NODE_OPEN, {}, {}, 16000, 48000};
    }
    fr_node_config config()
    {
        fr_node_config c = App::config();
        c.ctx = this;
        c.on_link = [](void *ctx, bool up) { static_cast<Studio *>(ctx)->links += up ? 1 : -1; };
        c.on_log = nullptr;
        c.instruments = table.data();
        c.instrument_count = table.size();
        c.on_camera = [](void *ctx, size_t i, const fr_node_camera_wish *w) {
            Studio *s = static_cast<Studio *>(ctx);
            const std::lock_guard lock(s->mu);
            s->wish[i] = *w;
            ++s->wishes;
        };
        c.on_microphone = [](void *ctx, size_t, uint32_t hz) { static_cast<Studio *>(ctx)->rate = hz; };
        return c;
    }
    void work(fr_node *n)
    {
        worker = std::thread([this, n] {
            uint32_t sample = 0;
            while (!over) {
                for (size_t i = 0; i < 2; ++i) {
                    fr_node_camera_wish w;
                    {
                        const std::lock_guard lock(mu);
                        w = wish[i];
                    }
                    if (w.running) {
                        const auto jpeg = frt::fake_jpeg(5000, w.short_side, w.long_side, 7);  // held upright
                        given += fr_node_give_picture(n, i, jpeg.data(), jpeg.size(), 2000) ? 1 : 0;
                    }
                }
                if (const uint32_t hz = rate; hz != 0) {
                    std::vector<int16_t> pcm(hz / 100);
                    for (int16_t &x : pcm) {
                        x = static_cast<int16_t>(sample++ % 1000);
                    }
                    fr_node_give_sound(n, 2, pcm.data(), pcm.size());
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
            }
        });
    }
    void rest()
    {
        over = true;
        worker.join();
    }
    fr_node_camera_wish asked(size_t i)
    {
        const std::lock_guard lock(mu);
        return wish[i];
    }

    std::array<fr_node_instrument, 3> table;
    std::array<fr_node_camera_wish, 2> wish{};
    int wishes = 0;
    std::atomic<uint32_t> rate{0};
    std::atomic<int> given{0};
    std::atomic<bool> over{false};
    std::thread worker;
};

template <class Args>
std::vector<uint8_t> encoded(const Args &a)
{
    std::vector<uint8_t> out(Args::kMaxSize);
    fr::wire::Writer w(out.data(), out.size());
    encode(a, w);
    out.resize(w.bytes().size());
    return out;
}

uint8_t byte(const std::string &s, size_t i)
{
    return static_cast<uint8_t>(s[i]);
}

}  // namespace

TEST(embed_node_streams_the_programs_cameras_and_microphone)
{
    fr::audio::engine().set_manual(false);  // other tests drive it by hand; here its threads run
    StreamPort streams;
    frt::MiniHub hub(0x0005, 0x00AB, 7);
    REQUIRE(hub.start());
    Studio a(hub.port());
    fr_node_config c = a.config();
    c.http_port = streams.port;
    fr_node *n = fr_node_start(&c);
    REQUIRE(n != nullptr);
    a.work(n);
    REQUIRE(serve(hub, 3000, [&] { return a.links.load() == 1; }));
    constexpr uint8_t kBack = 2, kFront = 3, kMic = 4;
    const auto state = [&](uint8_t port, uint8_t prop) {  // the newest STATE's field 1; -1: none came
        int v = -1;
        for (const auto &h : hub.heard) {
            if (h.cls == fr::wire::kClsState && h.port == port && h.kind == prop) {
                v = static_cast<int>(frt::field_u(h.body, 1));
            }
        }
        return v;
    };
    const auto ended = [&](uint8_t port) {  // the last stream_ended's reason; -1: none came
        int v = -1;
        for (const auto &h : hub.heard) {
            if (h.cls == fr::wire::kClsEvent && h.port == port && h.kind == 1) {
                v = static_cast<int>(frt::field_u(h.body, 2));
            }
        }
        return v;
    };
    hub.command(0, fr::cap::Node::kCmdGetState, {});  // as a hub does in its handshake
    serve(hub, 100, [] { return false; });
    CHECK(!a.asked(0).running);  // nothing films, nothing listens, until somebody asks
    CHECK_EQ(a.rate.load(), 0u);
    CHECK(serve(hub, 2000, [&] { return state(kFront, fr::cap::Camera::kPropAccess) == 1; }));

    // A camera and the microphone at once.
    hub.command(kBack, fr::cap::Camera::kCmdStreamStart, encoded(fr::cap::CameraStreamStartArgs{.stream_id = 11}));
    REQUIRE(serve(hub, 3000, [&] { return streams.post(0).chunks.size() >= 5; }));
    hub.command(kMic, fr::cap::AudioIn::kCmdStreamStart, encoded(fr::cap::AudioInStreamStartArgs{.stream_id = 12}));
    REQUIRE(serve(hub, 4000, [&] { return streams.post(1).chunks.size() >= 3; }));
    const auto pictures = streams.post(0);
    CHECK(pictures.head.find("POST /v1/stream/in/11 ") == 0);
    CHECK(pictures.head.find("X-Fr-Device: 02a0b1c2d3e4") != std::string::npos);
    CHECK_EQ(pictures.chunks[0].size(), size_t{5024});
    CHECK_EQ(byte(pictures.chunks[0], 12) | byte(pictures.chunks[0], 13) << 8, 720);
    CHECK_EQ(byte(pictures.chunks[0], 14) | byte(pictures.chunks[0], 15) << 8, 1280);
    CHECK_EQ(byte(pictures.chunks[0], 17), 6);  // hd, turned
    const auto sound = streams.post(1);
    CHECK(sound.head.find("POST /v1/audio/in/12 ") == 0);
    CHECK(sound.head.find("rate=16000") != std::string::npos);
    CHECK_EQ(sound.chunks[0].size(), size_t{8 + 1600 * 2});
    CHECK(a.asked(0).running);
    CHECK_EQ(a.asked(0).long_side, 1280);
    CHECK_EQ(a.asked(0).quality, 60);
    CHECK_EQ(a.asked(0).max_fps, 0);

    // It gets warm: the program is asked for less.
    fr_node_set_hot(n, true);
    CHECK(serve(hub, 3000, [&] { return a.asked(0).max_fps == 15; }));
    CHECK(serve(hub, 2000, [&] { return state(kBack, fr::cap::Camera::kPropLess) == 2; }));
    fr_node_set_hot(n, false);

    // STOP on the device, then the program takes its microphone.
    fr_node_stop_stream(n, 0);
    CHECK(serve(hub, 2000, [&] { return ended(kBack) == 0; }));
    CHECK(!a.asked(0).running);
    CHECK(streams.post(0).ended);
    fr_node_set_access(n, 2, FR_NODE_TAKEN);
    CHECK(serve(hub, 2000, [&] { return a.rate.load() == 0; }));
    CHECK(serve(hub, 2000, [&] { return ended(kMic) == 5; }));
    fr_node_set_access(n, 2, FR_NODE_OPEN);

    // The one that was off, switched on; then the program leaves the screen in the middle of its stream.
    fr_node_set_access(n, 1, FR_NODE_OPEN);
    CHECK(serve(hub, 2000, [&] { return state(kFront, fr::cap::Camera::kPropAccess) == 0; }));
    hub.command(kFront, fr::cap::Camera::kCmdStreamStart, encoded(fr::cap::CameraStreamStartArgs{.stream_id = 13}));
    REQUIRE(serve(hub, 3000, [&] { return streams.post(2).chunks.size() >= 5; }));
    a.rest();  // nothing may be handed over once fr_node_stop() was called
    stop(hub, n, FR_NODE_BYE_SLEEP);
    CHECK(!a.asked(1).running);  // told, so that no camera runs on after its node
    CHECK(serve(hub, 1000, [&] { return streams.post(2).closed; }));
    CHECK_EQ(hub.byes.empty() ? 0xFF : hub.byes.back(), fr::net::kByeSleep);
    fr::audio::engine().set_manual(true);
}
