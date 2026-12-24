// The node inside another program (fr_embed, design unify-u1-stage3 D8) through its C interface, against a small hub on
// loopback: what it refuses to start with, one node a process, the link callback, the battery from another thread, the
// BYE of each stop, and the boot counter and alias it keeps between starts. The Swift side of the same interface runs
// against a real hub in packages/hub/test/embed-node.test.ts. The program's cameras and microphone (design phone-p1 D3):
// the table it may give, and streams started by the hub's commands, on the node's own threads; its button, its sensors,
// its lamp, its vibration (D2) and its screen (design screen-s1 D2) the same way.
#include <unistd.h>

#include <array>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "audio_in.hpp"
#include "button.hpp"
#include "camera.hpp"
#include "display.hpp"
#include "fr/audio/engine.hpp"
#include "fr/posix/store.hpp"
#include "fr_node.h"
#include "haptic.hpp"
#include "led.hpp"
#include "sensor.hpp"
#include "tests/camera_fakes.hpp"
#include "tests/fixture_link.hpp"
#include "tests/mini_hub.hpp"
#include "tests/stream_port.hpp"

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

namespace {

fr_node_instrument instrument(fr_node_kind kind, const char *name, fr_node_access access = FR_NODE_OPEN)
{
    fr_node_instrument i{};
    i.kind = kind;
    i.name = name;
    i.access = access;
    return i;
}

}  // namespace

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
        fr_node_instrument i = instrument(FR_NODE_CAMERA, name);
        i.size = static_cast<fr_node_size>(size);
        i.max_size = static_cast<fr_node_size>(max);
        return i;
    };
    const auto mic = [](const char *name, uint32_t hz = 0, uint32_t max = 0) {
        fr_node_instrument i = instrument(FR_NODE_MICROPHONE, name);
        i.sample_hz = hz;
        i.max_sample_hz = max;
        return i;
    };
    const auto sensor = [](const char *name, const std::vector<fr_node_channel> &channels) {
        fr_node_instrument i = instrument(FR_NODE_SENSOR, name);
        i.channels = channels.data();
        i.channel_count = channels.size();
        return i;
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
    says("not a camera", {instrument(static_cast<fr_node_kind>(0), "x")});
    const auto screen = [](const char *name, uint16_t w = 390, uint16_t h = 844) {
        fr_node_instrument i = instrument(FR_NODE_SCREEN, name);
        i.width = w;
        i.height = h;
        return i;
    };
    says("1 screen at most", {screen("screen"), screen("other")});
    says("a width and a height", {screen("screen", 390, 0)});
    says("14 at most", std::vector<fr_node_instrument>(15, instrument(FR_NODE_BUTTON, "x")));
    const std::vector<fr_node_channel> none{}, twice{{"x", FR_NODE_NUMBER}, {"x", FR_NODE_ANGLE}}, space{{"a b", FR_NODE_NUMBER}},
        what{{"x", static_cast<fr_node_quantity>(13)}}, many(17, {"x", FR_NODE_NUMBER});
    std::vector<fr_node_channel> wide;  // nine names of 15: 143 bytes with the spaces between them
    static constexpr const char *kLong[] = {"aaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbb", "ccccccccccccccc", "ddddddddddddddd", "eeeeeeeeeeeeeee",
                                            "fffffffffffffff", "ggggggggggggggg", "hhhhhhhhhhhhhhh", "iiiiiiiiiiiiiii"};
    for (const char *name : kLong) {
        wide.push_back({name, FR_NODE_NUMBER});
    }
    says("1 to 16 channels", {sensor("s", none)});
    says("1 to 16 channels", {sensor("s", wide)});
    says("a name of its own", {sensor("s", twice)});
    says("a name of its own", {sensor("s", space)});
    says("a name of its own", {sensor("s", what)});
    says("a name of its own", {sensor("s", many)});
    CHECK(!fr_node_give_sample(nullptr, 0, nullptr, 0, 0));
    fr_node_set_pressed(nullptr, 0, true);
    fr_node_showed(nullptr, 0, 1, FR_NODE_SHOWED_UP);
    fr_node_set_showing(nullptr, 0, FR_NODE_SHOW_CLOCK, nullptr);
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
        table[0] = instrument(FR_NODE_CAMERA, "back");
        table[1] = instrument(FR_NODE_CAMERA, "front", FR_NODE_OFF);
        table[2] = instrument(FR_NODE_MICROPHONE, "mic");
        table[2].sample_hz = 16000;
        table[2].max_sample_hz = 48000;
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
    frt::StreamPort streams;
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

namespace {

/** A phone without its cameras: every sensor a phone has, and a button. More streams at once than a board ever runs. */
struct Phone : App {
    static constexpr size_t kButton = 6, kSensors = 6;
    explicit Phone(uint16_t hub_port) : App(hub_port)
    {
        static constexpr const char *kNames[] = {"motion", "compass", "air", "near", "light", "place"};
        for (size_t i = 0; i < kSensors; ++i) {
            table[i] = instrument(FR_NODE_SENSOR, kNames[i]);
            table[i].channels = i == 0 ? kMotion.data() : i == 3 ? &kNear : i == 5 ? kPlace.data() : &kOne;
            table[i].channel_count = i == 0 ? kMotion.size() : i == 5 ? kPlace.size() : 1;
            table[i].max_rate_hz = i == 0 ? 100 : 10;
            table[i].quiet = i == 5;
        }
        table[4].access = FR_NODE_OFF;
        table[kButton] = instrument(FR_NODE_BUTTON, "button");
    }
    fr_node_config config()
    {
        fr_node_config c = App::config();
        c.ctx = this;
        c.on_link = [](void *ctx, bool up) { static_cast<Phone *>(ctx)->links += up ? 1 : -1; };
        c.on_log = nullptr;
        c.instruments = table.data();
        c.instrument_count = table.size();
        c.on_sensor = [](void *ctx, size_t i, const fr_node_sensor_wish *w) {
            Phone *p = static_cast<Phone *>(ctx);
            p->rate[i] = w->rate_hz;
            p->every[i] = w->streaming;
        };
        return c;
    }
    /** Hands over a sample of each sensor that is asked to measure, at its rate. */
    void work(fr_node *n)
    {
        worker = std::thread([this, n] {
            for (int tick = 0; !over; ++tick) {
                for (size_t i = 0; i < kSensors; ++i) {
                    const int hz = rate[i];
                    if (hz == 0 || tick % (100 / hz) != 0) {
                        continue;
                    }
                    const std::array<int32_t, 9> v{tick, -9807, 0, 0, 0, 0, 0, 0, i == 0 ? 0 : 1};
                    const int32_t place[3] = {515000000, -1000000, FR_NODE_NO_VALUE};
                    const int32_t near = close ? 1 : 0;
                    const int32_t one = 1000 * static_cast<int32_t>(i);
                    const bool ok = i == 0   ? fr_node_give_sample(n, i, v.data(), v.size(), 3000)
                                    : i == 3 ? fr_node_give_sample(n, i, &near, 1, 0)
                                    : i == 5 ? fr_node_give_sample(n, i, place, 3, 0)
                                             : fr_node_give_sample(n, i, &one, 1, 0);
                    given[i] += ok ? 1 : 0;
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

    static constexpr std::array<fr_node_channel, 9> kMotion{{{"ax", FR_NODE_ACCELERATION}, {"ay", FR_NODE_ACCELERATION}, {"az", FR_NODE_ACCELERATION},
                                                             {"gx", FR_NODE_TURN_RATE}, {"gy", FR_NODE_TURN_RATE}, {"gz", FR_NODE_TURN_RATE},
                                                             {"roll", FR_NODE_ANGLE}, {"pitch", FR_NODE_ANGLE}, {"yaw", FR_NODE_ANGLE}}};
    static constexpr std::array<fr_node_channel, 3> kPlace{{{"lat", FR_NODE_POSITION}, {"lon", FR_NODE_POSITION}, {"height", FR_NODE_LENGTH}}};
    static constexpr fr_node_channel kNear{"near", FR_NODE_NEAR};
    static constexpr fr_node_channel kOne{"value", FR_NODE_NUMBER};
    std::array<fr_node_instrument, 7> table{};
    std::array<std::atomic<int>, kSensors> rate{};
    std::array<std::atomic<bool>, kSensors> every{};
    std::array<std::atomic<int>, kSensors> given{};
    std::atomic<bool> close{false};
    std::atomic<bool> over{false};
    std::thread worker;
};

}  // namespace

TEST(embed_node_lends_the_programs_sensors_and_button)
{
    fr::audio::engine().set_manual(false);
    frt::StreamPort streams;
    frt::MiniHub hub(0x0005, 0x00AB, 7);
    REQUIRE(hub.start());
    Phone a(hub.port());
    fr_node_config c = a.config();
    c.http_port = streams.port;
    fr_node *n = fr_node_start(&c);
    REQUIRE(n != nullptr);
    a.work(n);
    REQUIRE(serve(hub, 3000, [&] { return a.links.load() == 1; }));
    constexpr uint8_t kMotion = 2, kNear = 5, kLight = 6, kPlace = 7, kButton = 8;
    const auto newest = [&](uint8_t port, uint8_t prop) {  // the newest STATE's body
        std::vector<uint8_t> body;
        for (const auto &h : hub.heard) {
            if (h.cls == fr::wire::kClsState && h.port == port && h.kind == prop) {
                body = h.body;
            }
        }
        return body;
    };
    const auto values = [&](uint8_t port) { return *fr::cap::decode_sensor_values_state(newest(port, fr::cap::Sensor::kPropValues)); };
    const auto events = [&](uint8_t port, uint8_t kind) {
        size_t k = 0;
        for (const auto &h : hub.heard) {
            k += h.cls == fr::wire::kClsEvent && h.port == port && h.kind == kind ? 1 : 0;
        }
        return k;
    };
    hub.command(0, fr::cap::Node::kCmdGetState, {});  // as a hub does in its handshake

    // What it is, and its newest values once a second; the place says nothing by itself.
    REQUIRE(serve(hub, 3000, [&] { return values(kMotion).size() == 9; }));
    CHECK_EQ(values(kMotion)[1], -9807);
    CHECK_EQ(a.rate[0].load(), 1);
    CHECK(!a.every[0].load());
    const auto names = newest(kMotion, fr::cap::Sensor::kPropNames);
    CHECK(fr::cap::decode_sensor_names_state(names) == std::string_view("ax ay az gx gy gz roll pitch yaw"));
    CHECK_EQ(a.rate[5].load(), 0);
    CHECK_EQ(a.given[5].load(), 0);
    CHECK_EQ(values(kPlace).size(), size_t{0});
    CHECK_EQ(a.rate[4].load(), 0);  // off
    CHECK(serve(hub, 1000, [&] { return frt::field_u(newest(kLight, fr::cap::Sensor::kPropAccess), 1) == 1; }));

    // Somebody asks where it is: it measures for that, and still reports nothing.
    hub.command(kPlace, fr::cap::Sensor::kCmdRead, {});
    CHECK(serve(hub, 2000, [&] { return a.given[5].load() > 0; }));
    CHECK_EQ(values(kPlace).size(), size_t{0});

    // Something comes close.
    a.close = true;
    CHECK(serve(hub, 2500, [&] { return values(kNear).size() == 1 && values(kNear)[0] == 1; }));

    // Five streams at once.
    for (uint8_t i = 0; i < Phone::kSensors; ++i) {
        hub.command(static_cast<uint8_t>(kMotion + i), fr::cap::Sensor::kCmdStreamStart,
                    encoded(fr::cap::SensorStreamStartArgs{.stream_id = 20u + i, .seconds = 1}));
    }
    CHECK(serve(hub, 6000, [&] {
        return events(2, 1) + events(3, 1) + events(4, 1) + events(5, 1) + events(7, 1) == 5;
    }));
    for (size_t i = 0; i < 5; ++i) {
        const auto post = streams.post(i);
        CHECK(post.ended);
        CHECK(post.head.find("X-Fr-Kind: samples\r\n") != std::string::npos);
        CHECK(post.chunks.size() >= 5);
    }
    CHECK_EQ(events(kLight, 1), size_t{0});  // it is off: refused
    CHECK(serve(hub, 1000, [&] { return a.rate[0] == 1 && !a.every[0] && !a.every[5]; }));  // the place rests 15 s after its read

    // A press, and the edge of its end, from another thread than the node's.
    fr_node_set_pressed(n, Phone::kButton, true);
    fr_node_set_pressed(n, Phone::kButton, true);
    CHECK(serve(hub, 1000, [&] { return events(kButton, fr::cap::Button::kEventDown) == 1; }));
    serve(hub, 60, [] { return false; });
    fr_node_set_pressed(n, Phone::kButton, false);
    CHECK(serve(hub, 1000, [&] { return events(kButton, fr::cap::Button::kEventUp) == 1; }));
    CHECK_EQ(events(kButton, fr::cap::Button::kEventDown), size_t{1});

    // STOP, and a node that ends in the middle of a stream.
    hub.command(kMotion, fr::cap::Sensor::kCmdStreamStart, encoded(fr::cap::SensorStreamStartArgs{.stream_id = 30, .seconds = 0}));
    CHECK(serve(hub, 2000, [&] { return streams.post(5).chunks.size() > 2; }));
    fr_node_stop_stream(n, 0);
    CHECK(serve(hub, 2000, [&] { return events(kMotion, 1) == 2; }));
    hub.command(kMotion, fr::cap::Sensor::kCmdStreamStart, encoded(fr::cap::SensorStreamStartArgs{.stream_id = 31, .seconds = 0}));
    CHECK(serve(hub, 2000, [&] { return streams.post(6).chunks.size() > 2; }));
    a.rest();
    stop(hub, n, FR_NODE_BYE_SLEEP);
    CHECK_EQ(a.rate[0].load(), 0);  // told to rest, so that nothing measures on after its node
    CHECK(serve(hub, 1000, [&] { return streams.post(6).closed; }));
    fr::audio::engine().set_manual(true);
}

namespace {

/** A program with a lamp and a vibration, and what it was asked, in order: "lamp 255", "shake 40"; the lengths apart. */
struct Glow : App {
    explicit Glow(uint16_t hub_port) : App(hub_port)
    {
        frt::fixture_link() = {};  // in this suite link_info() is the fixture's: a live hub, until a test says otherwise
        table[0] = instrument(FR_NODE_VIBRATION, "haptic", FR_NODE_OFF);
        table[1] = instrument(FR_NODE_LAMP, "torch");
    }
    fr_node_config config()
    {
        fr_node_config c = App::config();
        c.ctx = this;
        c.on_link = [](void *ctx, bool up) { static_cast<Glow *>(ctx)->links += up ? 1 : -1; };
        c.on_log = nullptr;
        c.instruments = table.data();
        c.instrument_count = table.size();
        c.on_lamp = [](void *ctx, size_t i, uint8_t brightness) {
            static_cast<Glow *>(ctx)->hear(i, "lamp " + std::to_string(brightness));
        };
        c.on_vibration = [](void *ctx, size_t i, uint8_t level, uint32_t ms) {
            Glow *g = static_cast<Glow *>(ctx);
            g->hear(i, "shake " + std::to_string(level));
            const std::lock_guard lock(g->mu);
            g->lengths.push_back(ms);
        };
        return c;
    }
    void hear(size_t i, const std::string &what)
    {
        const std::lock_guard lock(mu);
        asked[i] += (asked[i].empty() ? "" : ", ") + what;
    }
    /** What it was asked since the last look. */
    std::string take(size_t i)
    {
        const std::lock_guard lock(mu);
        return std::exchange(asked[i], {});
    }
    std::string so_far(size_t i)
    {
        const std::lock_guard lock(mu);
        return asked[i];
    }

    std::array<fr_node_instrument, 2> table;
    std::array<std::string, 2> asked;
    std::vector<uint32_t> lengths;
};

}  // namespace

TEST(embed_node_lends_the_programs_lamp_and_vibration)
{
    fr::audio::engine().set_manual(false);
    frt::MiniHub hub(0x0005, 0x00AB, 7);
    REQUIRE(hub.start());
    Glow a(hub.port());
    fr_node_config c = a.config();
    fr_node *n = fr_node_start(&c);
    REQUIRE(n != nullptr);
    REQUIRE(serve(hub, 3000, [&] { return a.links.load() == 1; }));
    constexpr uint8_t kShake = 2, kLamp = 3;
    constexpr uint8_t kOk = 0;
    /** Sends the command; its result's status. */
    const auto ask = [&](uint8_t port, uint8_t cmd, const std::vector<uint8_t> &args = {}) {
        const size_t from = hub.heard.size();
        int status = -1;
        hub.command(port, cmd, args);
        CHECK(serve(hub, 2000, [&] {
            for (size_t i = from; i < hub.heard.size(); ++i) {
                if (hub.heard[i].cls == fr::wire::kClsResult) {
                    status = hub.heard[i].status;
                }
            }
            return status >= 0;
        }));
        return status;
    };
    const auto state = [&](uint8_t port, uint8_t prop) {
        int v = -1;
        for (const auto &h : hub.heard) {
            if (h.cls == fr::wire::kClsState && h.port == port && h.kind == prop) {
                v = static_cast<int>(frt::field_u(h.body, 1));
            }
        }
        return v;
    };
    const auto lamp_is = [&](const char *want) { return serve(hub, 2000, [&] { return a.so_far(1) == want; }); };
    const auto shake_is = [&](const char *want) { return serve(hub, 2000, [&] { return a.so_far(0) == want; }); };
    hub.command(0, fr::cap::Node::kCmdGetState, {});  // as a hub does in its handshake
    CHECK(serve(hub, 2000, [&] { return state(kShake, fr::cap::Haptic::kPropAccess) == 1 && state(kLamp, fr::cap::Led::kPropAccess) == 0; }));
    CHECK_EQ(a.so_far(0) + a.so_far(1), "");  // dark and still: it was asked nothing

    // The lamp: weaker, blinking (as little as 10 ms apart), as it was, out.
    using fr::cap::Haptic;
    using fr::cap::Led;
    CHECK_EQ(ask(kLamp, Led::kCmdSet, encoded(fr::cap::LedSetArgs{.on = true, .has_brightness = true, .brightness = 90})), kOk);
    CHECK_EQ(ask(kLamp, Led::kCmdBlink, encoded(fr::cap::LedBlinkArgs{.on_ms = 10, .off_ms = 10, .count = 2})), kOk);
    CHECK(lamp_is("lamp 90, lamp 0, lamp 90, lamp 0, lamp 90"));
    CHECK_EQ(ask(kLamp, Led::kCmdToggle), kOk);
    CHECK(lamp_is("lamp 90, lamp 0, lamp 90, lamp 0, lamp 90, lamp 0"));
    a.take(1);

    // The vibration: switched off by the person, then on; each step with its length.
    const auto pulse = encoded(fr::cap::HapticPulseArgs{.ms = 9000, .level = 40});
    const auto play = encoded(fr::cap::HapticPlayArgs{.steps = {30, 20, 30}, .level = 100, .repeat = 1});
    CHECK_EQ(ask(kShake, Haptic::kCmdPulse, pulse), static_cast<int>(fr::Err::unsupported));
    fr_node_set_access(n, 0, FR_NODE_OPEN);
    CHECK(serve(hub, 2000, [&] { return state(kShake, Haptic::kPropAccess) == 0; }));
    CHECK_EQ(ask(kShake, Haptic::kCmdPlay, play), kOk);
    CHECK(shake_is("shake 100, shake 0, shake 100, shake 0"));
    {
        // What is left of a step when it is said: a loop turn may be late.
        const std::lock_guard lock(a.mu);
        REQUIRE_EQ(a.lengths.size(), 4u);
        CHECK(a.lengths[0] > 0 && a.lengths[0] <= 30 && a.lengths[2] > 0 && a.lengths[2] <= 30);
        CHECK_EQ(a.lengths[1] + a.lengths[3], 0u);
    }
    a.take(0);

    // STOP on the device ends either; so does its switch, and the program taking it.
    CHECK_EQ(ask(kShake, Haptic::kCmdPulse, pulse), kOk);
    CHECK_EQ(ask(kLamp, Led::kCmdSet, encoded(fr::cap::LedSetArgs{.on = true})), kOk);
    fr_node_stop_stream(n, 0);
    fr_node_stop_stream(n, 1);
    CHECK(shake_is("shake 40, shake 0"));
    CHECK(lamp_is("lamp 90, lamp 0"));
    CHECK(serve(hub, 2000, [&] { return state(kLamp, Led::kPropOn) == 0 && state(kShake, Haptic::kPropActive) == 0; }));
    a.take(0);
    a.take(1);
    CHECK_EQ(ask(kShake, Haptic::kCmdPulse, pulse), kOk);
    CHECK_EQ(ask(kLamp, Led::kCmdSet, encoded(fr::cap::LedSetArgs{.on = true})), kOk);
    fr_node_set_access(n, 0, FR_NODE_OFF);
    fr_node_set_access(n, 1, FR_NODE_TAKEN);
    CHECK(shake_is("shake 40, shake 0"));
    CHECK(lamp_is("lamp 90, lamp 0"));
    CHECK_EQ(ask(kLamp, Led::kCmdToggle), static_cast<int>(fr::Err::busy));
    CHECK(serve(hub, 2000, [&] { return state(kShake, Haptic::kPropAccess) == 1 && state(kLamp, Led::kPropAccess) == 2; }));
    fr_node_set_access(n, 0, FR_NODE_OPEN);
    fr_node_set_access(n, 1, FR_NODE_OPEN);
    serve(hub, 100, [] { return false; });
    CHECK(a.take(0) == "shake 40, shake 0" && a.take(1) == "lamp 90, lamp 0");  // neither comes back by itself

    // The hub falls silent: nobody could put the lamp out any more.
    CHECK_EQ(ask(kLamp, Led::kCmdSet, encoded(fr::cap::LedSetArgs{.on = true})), kOk);
    serve(hub, 100, [] { return false; });
    CHECK_EQ(a.take(1), "lamp 90");
    frt::fixture_link().heard_at = -3'600'000'000;
    frt::fixture_link().hub_live = false;
    CHECK(lamp_is("lamp 0"));
    a.take(1);
    frt::fixture_link() = {};
    serve(hub, 50, [] { return false; });

    // The node ends while both are on.
    CHECK_EQ(ask(kShake, Haptic::kCmdPulse, pulse), kOk);
    CHECK_EQ(ask(kLamp, Led::kCmdSet, encoded(fr::cap::LedSetArgs{.on = true})), kOk);
    stop(hub, n, FR_NODE_BYE_SLEEP);
    CHECK_EQ(a.so_far(0), "shake 40, shake 0");
    CHECK_EQ(a.so_far(1), "lamp 90, lamp 0");
    fr::audio::engine().set_manual(true);
}

namespace {

/** A program with a button and a screen: what it was asked to show, and how bright to be. It answers when the test says so. */
struct Face : App {
    struct Asked {
        uint32_t ref;
        fr_node_show_what what;
        std::string text, emoji;
        uint32_t color, for_ms, show_id;
    };

    explicit Face(uint16_t hub_port) : App(hub_port)
    {
        table[0] = instrument(FR_NODE_BUTTON, "button");
        table[1] = instrument(FR_NODE_SCREEN, "screen", FR_NODE_OFF);
        table[1].width = 390;
        table[1].height = 844;
    }
    fr_node_config config()
    {
        fr_node_config c = App::config();
        c.ctx = this;
        c.on_link = [](void *ctx, bool up) { static_cast<Face *>(ctx)->links += up ? 1 : -1; };
        c.on_log = nullptr;
        c.instruments = table.data();
        c.instrument_count = table.size();
        c.on_show = [](void *ctx, size_t i, const fr_node_show *s) {
            Face *f = static_cast<Face *>(ctx);
            const std::lock_guard lock(f->mu);
            f->asked.push_back({s->ref, s->what, s->text, s->emoji, s->color, s->for_ms, s->show_id});
            f->at_once = f->at_once && i == 1;
            if (f->at_once) {
                fr_node_showed(f->node, i, s->ref, FR_NODE_SHOWED_BUSY);  // from inside the callback
            }
        };
        c.on_brightness = [](void *ctx, size_t, uint8_t level) {
            Face *f = static_cast<Face *>(ctx);
            const std::lock_guard lock(f->mu);
            f->levels.push_back(level);
        };
        return c;
    }
    size_t shows()
    {
        const std::lock_guard lock(mu);
        return asked.size();
    }

    std::array<fr_node_instrument, 2> table;
    std::vector<Asked> asked;
    std::vector<int> levels;
    fr_node *node = nullptr;
    bool at_once = false;
};

}  // namespace

TEST(embed_node_lends_the_programs_screen)
{
    using fr::cap::Display;
    using fr::cap::DisplayShow;
    using fr::cap::DisplayShowArgs;
    using fr::cap::DisplayShowHow;
    fr::audio::engine().set_manual(false);
    frt::fixture_link() = {};
    frt::MiniHub hub(0x0005, 0x00AB, 7);
    REQUIRE(hub.start());
    Face a(hub.port());
    fr_node_config c = a.config();
    fr_node *n = fr_node_start(&c);
    REQUIRE(n != nullptr);
    a.node = n;
    REQUIRE(serve(hub, 3000, [&] { return a.links.load() == 1; }));
    constexpr uint8_t kScreen = 3;
    constexpr int kOk = 0, kUnsupported = static_cast<int>(fr::Err::unsupported), kBusy = static_cast<int>(fr::Err::busy),
                  kInvalid = static_cast<int>(fr::Err::invalid_args);
    const auto ask = [&](uint8_t cmd, const std::vector<uint8_t> &args = {}) {
        const size_t from = hub.heard.size();
        int status = -1;
        hub.command(kScreen, cmd, args);
        CHECK(serve(hub, 2000, [&] {
            for (size_t i = from; i < hub.heard.size(); ++i) {
                if (hub.heard[i].cls == fr::wire::kClsResult) {
                    status = hub.heard[i].status;
                }
            }
            return status >= 0;
        }));
        return status;
    };
    const auto show = [&](const DisplayShowArgs &args) { return ask(Display::kCmdShow, encoded(args)); };
    const auto newest = [&](uint8_t prop) {
        std::vector<uint8_t> body{0xFF};  // none yet
        for (const auto &h : hub.heard) {
            if (h.cls == fr::wire::kClsState && h.port == kScreen && h.kind == prop) {
                body = h.body;
            }
        }
        return body;
    };
    const auto is = [&](uint8_t prop, int want) {
        return serve(hub, 2000, [&] {
            const auto body = newest(prop);
            return body != std::vector<uint8_t>{0xFF} && static_cast<int>(frt::field_u(body, 1)) == want;
        });
    };
    const auto words = [&] {
        const auto body = newest(Display::kPropShown);
        return std::string(fr::cap::decode_display_shown_state(body).value_or("?"));
    };
    /** The `showed` events so far, each "ref how". */
    const auto told = [&] {
        std::string out;
        for (const auto &h : hub.heard) {
            if (h.cls == fr::wire::kClsEvent && h.port == kScreen && h.kind == Display::kEventShowed) {
                const auto e = fr::cap::decode_display_showed(h.body);
                out += (out.empty() ? "" : ", ") + (e ? std::to_string(e->ref) + " " + to_name(e->how) : std::string("?"));
            }
        }
        return out;
    };
    const auto told_is = [&](const char *want) { return serve(hub, 2000, [&] { return told() == want; }); };

    // Off, as an app's screen starts: the hub knows, and is told no, whatever it sends.
    hub.command(0, fr::cap::Node::kCmdGetState, {});
    CHECK(is(Display::kPropAccess, 1));
    CHECK(is(Display::kPropShowing, 0));
    CHECK(is(Display::kPropBrightness, 255));
    CHECK_EQ(words(), "");
    CHECK_EQ(show({.what = DisplayShow::clock}), kUnsupported);
    CHECK_EQ(show({.what = DisplayShow::image}), kUnsupported);
    CHECK_EQ(ask(Display::kCmdSetBrightness, encoded(fr::cap::DisplaySetBrightnessArgs{.level = 9})), kUnsupported);
    CHECK_EQ(a.shows(), 0u);

    // Switched on: a text comes as it was sent, at once, and how it went when the program knows.
    fr_node_set_access(n, 1, FR_NODE_OPEN);
    CHECK(is(Display::kPropAccess, 0));
    const std::string longest(1000, 'w');
    CHECK_EQ(show({.what = DisplayShow::text, .text = longest, .color = 0xFFD000, .emoji = "\xF0\x9F\x8D\xB2", .for_ms = 60'000, .ref = 77}), kOk);
    REQUIRE_EQ(a.shows(), 1u);
    {
        const std::lock_guard lock(a.mu);
        const Face::Asked &s = a.asked[0];
        CHECK_EQ(s.ref, 77u);
        CHECK_EQ(static_cast<int>(s.what), static_cast<int>(FR_NODE_SHOW_TEXT));
        CHECK(s.text == longest && s.emoji == "\xF0\x9F\x8D\xB2");
        CHECK_EQ(s.color, 0xFFD000u);
        CHECK_EQ(s.for_ms, 60'000u);
        CHECK_EQ(s.show_id, 0u);
    }
    serve(hub, 60, [] { return false; });
    CHECK_EQ(told(), "");
    CHECK(is(Display::kPropShowing, 0));  // nothing is there before the program says so
    const std::string moons = "\xF0\x9F\x8C\x99";
    std::string many = "a";
    for (int i = 0; i < 30; ++i) {
        many += moons;
    }
    fr_node_set_showing(n, 1, FR_NODE_SHOW_TEXT, many.c_str());
    fr_node_showed(n, 1, 77, FR_NODE_SHOWED_UP);
    CHECK(told_is("77 up"));
    CHECK(is(Display::kPropShowing, 1));
    CHECK_EQ(words(), many.substr(0, 1 + 23 * 4));  // 93 bytes: the 24th would be cut
    {
        // The state left before the event did.
        size_t state = 0, event = 0;
        for (size_t i = 0; i < hub.heard.size(); ++i) {
            const auto &h = hub.heard[i];
            if (h.port == kScreen) {
                state = h.cls == fr::wire::kClsState && h.kind == Display::kPropShowing ? i : state;
                event = h.cls == fr::wire::kClsEvent ? i : event;
            }
        }
        CHECK(state < event);
    }

    // An answer from inside the callback comes after the RESULT; a show nobody waits for has none.
    {
        const std::lock_guard lock(a.mu);
        a.at_once = true;
    }
    CHECK_EQ(show({.what = DisplayShow::view, .text = "cam/camera", .show_id = 5, .ref = 78}), kOk);
    CHECK(told_is("77 up, 78 busy"));
    CHECK_EQ(show({.what = DisplayShow::clock, .text = "earth-phase"}), kOk);
    {
        const std::lock_guard lock(a.mu);
        a.at_once = false;
        CHECK_EQ(a.asked.back().text, "earth-phase");
        CHECK_EQ(a.asked.back().ref, 0u);
    }
    fr_node_showed(n, 0, 79, FR_NODE_SHOWED_UP);  // that is the button
    fr_node_showed(n, 1, 79, static_cast<fr_node_showed_how>(6));
    fr_node_set_showing(n, 1, static_cast<fr_node_show_what>(7), "drawing");  // the program draws nothing for the hub
    serve(hub, 60, [] { return false; });
    CHECK_EQ(told(), "77 up, 78 busy");
    CHECK(is(Display::kPropShowing, 1));

    // What does not say what to show; the widget's 0 does.
    const size_t before = a.shows();
    for (const DisplayShow what : {DisplayShow::text, DisplayShow::image, DisplayShow::video, DisplayShow::sound, DisplayShow::view,
                                   DisplayShow::page, DisplayShow::drawing, static_cast<DisplayShow>(9)}) {
        CHECK_EQ(show({.what = what}), kInvalid);
    }
    CHECK_EQ(show({.what = DisplayShow::image, .text = "sea.jpg"}), kInvalid);
    CHECK_EQ(a.shows(), before);
    CHECK_EQ(show({.what = DisplayShow::text, .emoji = "\xF0\x9F\x8D\xB2"}), kOk);
    CHECK_EQ(show({.what = DisplayShow::page, .text = "http://lab.local/"}), kOk);
    CHECK_EQ(show({.what = DisplayShow::page, .text = "plan", .show_id = 6}), kOk);
    CHECK_EQ(show({.what = DisplayShow::widget, .show_id = 12, .ref = 80}), kOk);
    CHECK_EQ(show({.what = DisplayShow::widget}), kOk);
    CHECK_EQ(a.shows(), before + 5);

    // How bright: each time, and never quite dark. None of the drawing commands.
    for (const uint8_t level : {255, 40, 0}) {
        CHECK_EQ(ask(Display::kCmdSetBrightness, encoded(fr::cap::DisplaySetBrightnessArgs{.level = level})), kOk);
    }
    {
        const std::lock_guard lock(a.mu);
        CHECK(a.levels == (std::vector<int>{255, 40, 1}));
    }
    CHECK(is(Display::kPropBrightness, 1));
    CHECK_EQ(ask(Display::kCmdClear, encoded(fr::cap::DisplayClearArgs{})), kUnsupported);
    CHECK_EQ(ask(Display::kCmdText, encoded(fr::cap::DisplayTextArgs{.text = "x"})), kUnsupported);
    CHECK_EQ(ask(Display::kCmdRefresh, encoded(fr::cap::DisplayRefreshArgs{})), kUnsupported);

    // The program needs its screen: the hub hears so with the next `show`, and what was there is the program's to end.
    fr_node_set_access(n, 1, FR_NODE_TAKEN);
    fr_node_set_showing(n, 1, FR_NODE_SHOW_CLOCK, nullptr);
    CHECK_EQ(show({.what = DisplayShow::text, .text = "Dinner"}), kBusy);
    CHECK(is(Display::kPropAccess, 2));
    CHECK(is(Display::kPropShowing, 0));
    CHECK_EQ(words(), "");
    CHECK_EQ(a.shows(), before + 5);
    fr_node_set_access(n, 1, FR_NODE_OPEN);
    CHECK(is(Display::kPropAccess, 0));
    fr_node_set_showing(n, 1, FR_NODE_SHOW_WIDGET, "How was it?");
    CHECK(is(Display::kPropShowing, 8));
    CHECK_EQ(words(), "How was it?");
    fr_node_stop_stream(n, 1);  // nothing streams: it stays

    // A node that starts again inside the same program: what the page has up is still there, and an answer to somebody of
    // the boot before is nobody's.
    hub.command(0, fr::cap::Node::kCmdReboot, {});
    CHECK(serve(hub, 3000, [&] { return a.links.load() == 0; }));
    CHECK(serve(hub, 5000, [&] { return a.links.load() == 1; }));
    hub.heard.clear();
    hub.command(0, fr::cap::Node::kCmdGetState, {});
    CHECK(is(Display::kPropShowing, 8));
    CHECK_EQ(words(), "How was it?");
    CHECK(is(Display::kPropBrightness, 1));
    CHECK_EQ(told(), "");
    stop(hub, n, FR_NODE_BYE_SLEEP);

    // A program that lists a screen and cannot show anything says so.
    c.on_show = nullptr;
    a.table[1].access = FR_NODE_OPEN;
    n = fr_node_start(&c);
    REQUIRE(n != nullptr);
    REQUIRE(serve(hub, 3000, [&] { return a.links.load() == 1; }));
    CHECK_EQ(show({.what = DisplayShow::clock}), kUnsupported);
    stop(hub, n, FR_NODE_BYE_SHUTDOWN);
    fr::audio::engine().set_manual(true);
}
