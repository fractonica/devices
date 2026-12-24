// SensorService (design phone-p1 D2) against FakeCore, a source that gives what the test says and a loopback hub that reads
// the smp1 stream: what the source is asked for between streams, in one and for a `read`; `values` past its deadbands and
// at most every idle_ms, `near` and a lost value at once; the POST's route, headers and blocks; the ring's drops as a jump
// of first_index counted in `dropped`; how a stream ends (done, stopped, interrupted, error, net_lost); access. fr_stream
// runs by hand (Engine::set_manual): each round one sample when the source runs, one pass, then 10 ms of core time.
#include <array>
#include <functional>
#include <string>
#include <vector>

#include "fr/audio/engine.hpp"
#include "fr/services/sensor_service.hpp"
#include "tests/fake_core.hpp"
#include "tests/stream_port.hpp"
#include "tests/test.hpp"

namespace {

using fr::cap::SensorAccess;
using Reason = fr::cap::SensorStreamEndReason;
using fr::hal::Quantity;

constexpr uint8_t kPort = 4;

class FakeSensor final : public fr::hal::SensorSource
{
public:
    struct Asked {
        uint16_t hz;
        bool streaming;
        bool operator==(const Asked &) const = default;
    };
    explicit FakeSensor(std::vector<fr::hal::SensorChannel> list) : channels_(std::move(list)) {}
    fr::Status init(fr::Core &, fr::hal::SensorSink &s) override
    {
        sink = &s;
        return {};
    }
    std::span<const fr::hal::SensorChannel> channels() const override { return channels_; }
    uint16_t max_hz() const override { return 100; }
    fr::Status run(uint16_t hz, bool streaming) override
    {
        asked.push_back({hz, streaming});
        if (broken && streaming) {
            return std::unexpected(fr::Err::failed);
        }
        return {};
    }
    fr::hal::Access access() const override { return open; }
    fr::hal::Selftest selftest() override { return {true, "fake sensor"}; }

    std::vector<fr::hal::SensorChannel> channels_;
    fr::hal::SensorSink *sink = nullptr;
    std::vector<Asked> asked;
    fr::hal::Access open = fr::hal::Access::open;
    bool broken = false;
};

class TestHost final : public fr::stream::StreamHost
{
public:
    bool endpoint(fr::stream::Endpoint &out) override
    {
        out.ipv4 = 0x7F000001;
        out.port = port;
        return port != 0;
    }
    const char *device_id() const override { return "a1b2c3d4e5f6"; }
    uint16_t port = 0;
};

uint32_t u32(const std::string &s, size_t at)
{
    uint32_t v = 0;
    for (size_t i = 0; i < 4; ++i) {
        v |= static_cast<uint32_t>(static_cast<uint8_t>(s[at + i])) << (8 * i);
    }
    return v;
}

struct Rig {
    explicit Rig(fr::cap::SensorConfig cfg = {}, std::vector<fr::hal::SensorChannel> list = {{"ax", Quantity::acceleration}, {"yaw", Quantity::angle}})
        : src(std::move(list)), svc(src, cfg)
    {
        fr::audio::engine().set_manual(true);
        fr::stream::set_stream_host(&host);
        svc.attach(kPort, "motion", sink);
    }
    ~Rig() { fr::stream::set_stream_host(nullptr); }

    void give(std::initializer_list<int32_t> v) { src.sink->on_sample(core.now(), {v.begin(), v.size()}); }
    /** Rounds of 10 ms: a sample {counter, 0} while a stream has the source running, a pass, the time; until `done`. */
    bool run(const std::function<bool()> &done, int max = 400)
    {
        for (int i = 0; i < max; ++i) {
            if (!src.asked.empty() && src.asked.back().streaming) {
                give({n++, 0});
            }
            fr::audio::engine().stream_once();
            core.advance_ms(10);
            if (done()) {
                return true;
            }
        }
        return false;
    }
    std::vector<std::vector<int32_t>> values() const
    {
        std::vector<std::vector<int32_t>> out;
        for (const auto &e : sink.properties()) {
            if (e.id == fr::cap::Sensor::kPropValues) {
                const auto v = *fr::cap::decode_sensor_values_state(e.bytes);
                out.emplace_back(v.begin(), v.end());
            }
        }
        return out;
    }
    fr::cap::SensorStreamEnded end(size_t i = 0) const { return *fr::cap::decode_sensor_stream_ended(sink.events().at(i).bytes); }
    std::expected<fr::cap::SensorStreamStartResult, fr::Err> start(uint32_t id, uint16_t seconds, uint16_t hz = 0)
    {
        fr::cap::SensorStreamStartArgs a{};
        a.stream_id = id;
        a.seconds = seconds;
        a.has_rate_hz = hz != 0;
        a.rate_hz = hz;
        return svc.stream_start(a);
    }

    frt::FakeCore core;
    frt::RecordingSink sink{core};
    TestHost host;
    FakeSensor src;
    fr::SensorService svc;
    int32_t n = 0;
};

using Values = std::vector<std::vector<int32_t>>;

TEST(sensor_service_says_what_it_measures)
{
    Rig rig;
    REQUIRE(rig.svc.init(rig.core));
    CHECK(rig.svc.names() == "ax yaw");
    CHECK(rig.svc.quantities() == (fr::proto::Array<fr::cap::SensorQuantity, 16>{fr::cap::SensorQuantity::acceleration, fr::cap::SensorQuantity::angle}));
    CHECK_EQ(rig.svc.traits().max_hz, 100);
    CHECK(!rig.svc.traits().quiet);
    CHECK(rig.src.asked == (std::vector<FakeSensor::Asked>{{1, false}}));  // once a second, for `values`
    CHECK(rig.svc.selftest().ok);

    // What is no sensor.
    Rig none({}, {});
    CHECK(!none.svc.init(none.core));
    Rig many({}, std::vector<fr::hal::SensorChannel>(17, {"x", Quantity::number}));
    CHECK(!many.svc.init(many.core));
    Rig wide({}, std::vector<fr::hal::SensorChannel>(9, {"aaaaaaaaaaaaaaa", Quantity::number}));
    CHECK(!wide.svc.init(wide.core));
}

TEST(sensor_service_reports_what_moved)
{
    Rig rig;
    REQUIRE(rig.svc.init(rig.core));
    rig.core.advance_ms(1000);
    CHECK(rig.values().empty());
    CHECK_EQ(rig.svc.read().error(), fr::Err::busy);  // nothing came yet
    rig.give({9807, 359'500});
    rig.core.advance_ms(250);
    CHECK(rig.values() == (Values{{9807, 359'500}}));  // the first one at once
    CHECK_EQ(rig.svc.read()->values[0], 9807);
    CHECK_EQ(rig.svc.read()->age_ms, 250u);
    rig.give({9850, 200});  // less than the deadbands; 359.5 and 0.2 degrees are 0.7 apart
    rig.core.advance_ms(2000);
    CHECK_EQ(rig.values().size(), 1u);
    rig.give({9500, 200});
    rig.core.advance_ms(250);
    CHECK(rig.values().back() == (std::vector<int32_t>{9500, 200}));
    rig.give({0, 200});  // a second has not passed
    rig.core.advance_ms(500);
    CHECK_EQ(rig.values().size(), 2u);
    rig.core.advance_ms(600);
    CHECK_EQ(rig.values().size(), 3u);
    rig.give({fr::hal::kSensorNoValue, 200});  // lost: at once
    rig.core.advance_ms(250);
    CHECK_EQ(rig.values().size(), 4u);
    rig.give({1, 2, 3});  // not its channels
    rig.core.advance_ms(2000);
    CHECK_EQ(rig.values().size(), 4u);

    Rig near({}, {{"near", Quantity::near}});
    REQUIRE(near.svc.init(near.core));
    for (int i = 0; i < 6; ++i) {
        near.give({i % 2});
        near.core.advance_ms(200);
    }
    CHECK(near.values() == (Values{{0}, {1}, {0}, {1}, {0}, {1}}));
}

TEST(sensor_service_quiet_measures_only_when_asked)
{
    Rig rig({.idle_ms = 0});
    REQUIRE(rig.svc.init(rig.core));
    CHECK(rig.svc.traits().quiet);
    rig.core.advance_ms(60'000);
    CHECK(rig.src.asked == (std::vector<FakeSensor::Asked>{{0, false}}));
    CHECK_EQ(rig.svc.read().error(), fr::Err::busy);
    CHECK_EQ(rig.src.asked.back().hz, 1);
    rig.core.advance_ms(3000);
    rig.give({515, -10});
    REQUIRE(rig.svc.read());
    CHECK_EQ(rig.svc.read()->values[0], 515);
    rig.core.advance_ms(14'000);
    CHECK_EQ(rig.src.asked.back().hz, 1);
    CHECK_EQ(rig.svc.read().error(), fr::Err::busy);  // 14 s old: no answer to where it is now
    rig.core.advance_ms(16'000);
    CHECK_EQ(rig.src.asked.back().hz, 0);
    CHECK(rig.values().empty());
    CHECK_EQ(rig.svc.values().size(), 0u);
    CHECK_EQ(rig.core.timers_running(), 0u);
}

TEST(sensor_service_streams_every_sample)
{
    frt::StreamPort hub;
    Rig rig;
    rig.host.port = hub.port;
    REQUIRE(rig.svc.init(rig.core));
    CHECK_EQ(rig.start(6, 1, 0)->rate_hz, 50);  // the config's
    REQUIRE(rig.svc.stream_stop({.stream_id = 6}));
    REQUIRE(rig.run([&] { return rig.sink.events().size() == 1; }));
    CHECK_EQ(rig.start(7, 1, 400)->rate_hz, 100);  // no more than it has
    CHECK(rig.src.asked.back() == (FakeSensor::Asked{100, true}));
    CHECK_EQ(rig.start(8, 1).error(), fr::Err::busy);
    CHECK_EQ(rig.svc.stream_stop({.stream_id = 8}).error(), fr::Err::not_found);
    REQUIRE(rig.run([&] { return rig.sink.events().size() == 2; }));
    CHECK_EQ(rig.src.asked.back().hz, 1);
    const auto post = hub.post(1);
    CHECK(post.head.starts_with("POST /v1/stream/in/7 HTTP/1.1\r\n"));
    CHECK(post.head.find("X-Fr-Device: a1b2c3d4e5f6\r\n") != std::string::npos);
    CHECK(post.head.find("X-Fr-Kind: samples\r\n") != std::string::npos);
    CHECK((post.head + "\r\n").find("X-Fr-Format: smp1\r\n") != std::string::npos);
    CHECK(post.ended);
    uint32_t next = 0;
    int32_t value = -1;
    uint32_t t = 0;
    for (size_t i = 0; i < post.chunks.size(); ++i) {
        const std::string &b = post.chunks[i];
        CHECK_EQ(u32(b, 0), i);
        CHECK_EQ(u32(b, 4), next);
        CHECK_EQ(u32(b, 8), 2u);  // two channels, and three zero bytes
        CHECK_EQ((b.size() - 12) % 12, 0u);
        for (size_t at = 12; at + 12 <= b.size(); at += 12, ++next) {
            if (next > 0) {
                CHECK_EQ(u32(b, at) - t, 10'000u);
                CHECK_EQ(static_cast<int32_t>(u32(b, at + 4)), value + 1);
            }
            t = u32(b, at);
            value = static_cast<int32_t>(u32(b, at + 4));
        }
    }
    CHECK(post.chunks.size() >= 14);  // one about every 50 ms
    const auto e = rig.end(1);
    CHECK(e.reason == Reason::done);
    CHECK_EQ(e.stream_id, 7u);
    CHECK_EQ(e.samples, next);
    CHECK_EQ(e.dropped, 0u);
    CHECK(next >= 90 && next <= 102);
    CHECK_EQ(rig.svc.last_status(), 200);
}

TEST(sensor_service_counts_what_it_dropped)
{
    frt::StreamPort hub;
    Rig rig;
    rig.host.port = hub.port;
    REQUIRE(rig.svc.init(rig.core));
    REQUIRE(rig.start(9, 0, 100));
    REQUIRE(rig.run([&] { return hub.post(0).chunks.size() >= 2; }));
    for (size_t i = 0; i < fr::SensorService::kRingSamples + 100; ++i) {  // no pass of fr_stream meanwhile
        rig.give({rig.n++, 0});
    }
    REQUIRE(rig.run([&] { return hub.post(0).chunks.size() >= 14; }));
    REQUIRE(rig.svc.stream_stop({.stream_id = 9}));
    REQUIRE(rig.run([&] { return !rig.sink.events().empty(); }));
    uint32_t next = 0, gaps = 0;
    for (const std::string &b : hub.post(0).chunks) {
        gaps += u32(b, 4) - next;
        next = u32(b, 4) + static_cast<uint32_t>((b.size() - 12) / 12);
    }
    const auto e = rig.end();
    CHECK(e.reason == Reason::stopped);
    CHECK_EQ(e.samples, next);
    CHECK_EQ(e.dropped, gaps);
    CHECK(gaps >= 95 && gaps <= 110);
}

TEST(sensor_service_ends_a_stream_that_cannot_go_on)
{
    const auto ended = [](Rig &rig) {
        CHECK(rig.run([&] { return !rig.sink.events().empty(); }));
        return rig.end();
    };
    {
        Rig rig;  // no hub to send to
        REQUIRE(rig.svc.init(rig.core));
        REQUIRE(rig.start(1, 0));
        CHECK(ended(rig).reason == Reason::net_lost);
        CHECK(!rig.svc.streaming());
    }
    {
        frt::StreamPort hub;
        hub.refuse = 404;
        Rig rig;
        rig.host.port = hub.port;
        REQUIRE(rig.svc.init(rig.core));
        REQUIRE(rig.start(1, 0));
        CHECK(ended(rig).reason == Reason::net_lost);
        CHECK_EQ(rig.svc.last_status(), 404);
    }
    {
        frt::StreamPort hub;
        Rig rig;
        rig.host.port = hub.port;
        rig.src.broken = true;
        REQUIRE(rig.svc.init(rig.core));
        REQUIRE(rig.start(1, 0));
        CHECK(ended(rig).reason == Reason::error);
    }
    {
        frt::StreamPort hub;
        Rig rig;
        rig.host.port = hub.port;
        REQUIRE(rig.svc.init(rig.core));
        REQUIRE(rig.start(1, 0));
        REQUIRE(rig.run([&] { return !hub.post(0).chunks.empty(); }));
        rig.src.open = fr::hal::Access::taken;
        rig.svc.access_changed();
        CHECK_EQ(rig.src.asked.back().hz, 0);
        CHECK(ended(rig).reason == Reason::interrupted);
        CHECK(rig.svc.access() == SensorAccess::taken);
        CHECK_EQ(rig.start(2, 0).error(), fr::Err::busy);
        CHECK_EQ(rig.svc.read().error(), fr::Err::busy);
        rig.src.open = fr::hal::Access::off;
        rig.svc.access_changed();
        CHECK_EQ(rig.start(2, 0).error(), fr::Err::unsupported);
        CHECK_EQ(rig.svc.read().error(), fr::Err::unsupported);
        rig.src.open = fr::hal::Access::open;
        rig.svc.access_changed();
        CHECK_EQ(rig.src.asked.back().hz, 1);
        CHECK_EQ(rig.svc.read().error(), fr::Err::busy);  // what was measured before is not what is there now
    }
}

}  // namespace
