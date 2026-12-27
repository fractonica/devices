// KeysService against FakeCore and a fake keyboard, and the matrix scan on a simulated diode matrix (design terminal-t1
// D9, D10).
#include <string>
#include <vector>

#include "fr/keys/matrix.hpp"
#include "fr/services/keys_service.hpp"
#include "tests/fake_core.hpp"
#include "tests/test.hpp"

namespace {

using frt::FakeCore;
using frt::RecordingSink;

constexpr uint8_t kPort = 1;

struct FakeKeys final : fr::hal::KeysSource {
    uint8_t r = 7, c = 5;
    fr::hal::KeysSink *sink = nullptr;
    fr::Status init(fr::Core &, fr::hal::KeysSink &s) override
    {
        sink = &s;
        return {};
    }
    uint8_t rows() const override { return r; }
    uint8_t columns() const override { return c; }
    fr::hal::Selftest selftest() override { return {true, "fake"}; }
};

fr::cap::KeysConfig config(std::vector<uint8_t> map = {}, uint16_t debounce_ms = 15)
{
    fr::cap::KeysConfig cfg;
    cfg.debounce_ms = debounce_ms;
    for (uint8_t v : map) {
        CHECK(cfg.map.push_back(v));
    }
    return cfg;
}

struct Rig {
    explicit Rig(fr::cap::KeysConfig cfg = config(), uint8_t rows = 7, uint8_t cols = 5) : src(make(rows, cols)), svc(src, cfg)
    {
        svc.attach(kPort, "keys", sink);
    }
    static FakeKeys make(uint8_t rows, uint8_t cols)
    {
        FakeKeys k;
        k.r = rows;
        k.c = cols;
        return k;
    }
    bool init()
    {
        if (!svc.init(core)) {
            return false;
        }
        scan(0);
        return true;
    }
    void scan(uint64_t closed)
    {
        src.sink->on_keys(closed, core.now());
        core.run_ready();
    }

    /** "down(3) held=1 up(3,40) held=0", and forgets it. */
    std::string trace()
    {
        std::string out;
        for (const auto &e : sink.log) {
            out += out.empty() ? "" : " ";
            if (!e.is_event) {
                out += "held=" + std::to_string(frt::field_u(e.bytes, 1));
            } else if (e.id == fr::cap::Keys::kEventDown) {
                CHECK(e.prio == fr::cap::Priority::realtime);
                out += "down(" + std::to_string(frt::field_u(e.bytes, 1)) + ")";
            } else {
                CHECK(e.prio == fr::cap::Priority::realtime);
                out += "up(" + std::to_string(frt::field_u(e.bytes, 1)) + "," + std::to_string(frt::field_u(e.bytes, 2)) + ")";
            }
        }
        sink.log.clear();
        return out;
    }

    FakeCore core;
    FakeKeys src;
    RecordingSink sink{core};
    fr::KeysService svc;
};

constexpr uint64_t key(unsigned p)
{
    return uint64_t{1} << p;
}

/** Two PCF8574 and a diode matrix: a closed switch pulls its column low while its row is low, and nothing flows back. */
struct SimPort {
    uint64_t closed = 0;
    uint8_t cols = 5;
    uint8_t shorted = 0;   // columns shorted to ground
    int fail_after = -1;   // transactions until the chips stop answering; -1 never
    uint8_t row_levels = 0xFF;
    int writes = 0;
    bool answers() { return fail_after < 0 || fail_after-- > 0; }
    bool rows(uint8_t levels)
    {
        ++writes;
        if (!answers()) {
            return false;
        }
        row_levels = levels;
        return true;
    }
    std::optional<uint8_t> columns()
    {
        if (!answers()) {
            return std::nullopt;
        }
        uint8_t levels = static_cast<uint8_t>(~shorted);
        for (unsigned p = 0; p < 64; ++p) {
            if ((closed & key(p)) != 0 && (row_levels & (1u << (p / cols))) == 0) {
                levels &= static_cast<uint8_t>(~(1u << (p % cols)));
            }
        }
        return levels;
    }
};

}  // namespace

TEST(keys_down_at_once_and_up_with_held_ms)
{
    Rig r;
    REQUIRE(r.init());
    CHECK_EQ(r.trace(), "");
    r.scan(key(12));
    CHECK_EQ(r.trace(), "down(12) held=1");
    r.core.advance_ms(120);
    r.scan(0);
    CHECK_EQ(r.trace(), "up(12,120) held=0");
    CHECK_EQ(r.svc.held(), 0u);
}

TEST(keys_many_held_each_reports_alone)
{
    Rig r;
    REQUIRE(r.init());
    r.scan(key(0));
    r.core.advance_ms(30);
    r.scan(key(0) | key(6) | key(34));
    CHECK_EQ(r.trace(), "down(0) held=1 down(6) held=2 down(34) held=3");
    r.core.advance_ms(30);
    r.scan(key(6) | key(34));
    CHECK_EQ(r.trace(), "up(0,60) held=2");
    r.core.advance_ms(30);
    r.scan(0);
    CHECK_EQ(r.trace(), "up(6,60) held=1 up(34,60) held=0");
}

TEST(keys_bounce_is_swallowed_and_a_short_tap_still_comes_up)
{
    Rig r;
    REQUIRE(r.init());
    r.scan(key(3));
    for (int i = 0; i < 4; ++i) {
        r.core.advance_ms(2);
        r.scan(i % 2 == 0 ? 0 : key(3));
    }
    CHECK_EQ(r.trace(), "down(3) held=1");
    // Let go 10 ms after the press, inside the 15 ms: no scan says anything new, the lockout's end does.
    r.core.advance_ms(2);
    r.scan(0);
    CHECK_EQ(r.trace(), "");
    r.core.advance_ms(5);
    CHECK_EQ(r.trace(), "up(3,15) held=0");
    CHECK_EQ(r.core.timers_running(), 0u);
}

TEST(keys_one_keys_lockout_does_not_delay_another)
{
    Rig r;
    REQUIRE(r.init());
    r.scan(key(3));
    r.core.advance_ms(1);
    r.scan(key(3) | key(4));
    CHECK_EQ(r.trace(), "down(3) held=1 down(4) held=2");
}

TEST(keys_numbers_come_from_the_map)
{
    // Two rows of three: the second row's middle has no switch, and the map stops one short of the last.
    Rig r(config({10, 11, 12, 20, 255}), 2, 3);
    REQUIRE(r.init());
    CHECK_EQ(r.svc.traits().keys, 4u);
    r.scan(key(0) | key(3) | key(4) | key(5));
    CHECK_EQ(r.trace(), "down(10) held=1 down(20) held=2");
}

TEST(keys_without_a_map_are_numbered_by_position)
{
    Rig r(config(), 8, 8);
    REQUIRE(r.init());
    CHECK_EQ(r.svc.traits().keys, 64u);
    r.scan(key(63));
    CHECK_EQ(r.trace(), "down(63) held=1");
}

TEST(keys_held_through_boot_count_but_never_go_down)
{
    Rig r;
    REQUIRE(static_cast<bool>(r.svc.init(r.core)));
    r.scan(key(7));
    CHECK_EQ(r.trace(), "held=1");
    r.core.advance_ms(500);
    r.scan(0);
    CHECK_EQ(r.trace(), "up(7,500) held=0");
}

TEST(keys_refuse_a_matrix_of_more_than_64)
{
    Rig r(config(), 9, 8);
    CHECK(!r.svc.init(r.core));
}

TEST(keys_no_debounce)
{
    Rig r(config({}, 0));
    REQUIRE(r.init());
    r.scan(key(1));
    r.scan(0);
    r.scan(key(1));
    CHECK_EQ(r.trace(), "down(1) held=1 up(1,0) held=0 down(1) held=1");
}

TEST(keys_inject_types_like_a_finger)
{
    using A = fr::cap::KeysKeyAction;
    Rig r(config({10, 11, 255, 13}), 2, 2);
    REQUIRE(r.init());
    CHECK(static_cast<bool>(r.svc.inject({.key = 13, .action = A::tap})));
    CHECK_EQ(r.trace(), "down(13) held=1");
    CHECK(!r.svc.inject({.key = 13, .action = A::tap}));  // still down
    r.core.advance_ms(15);
    CHECK_EQ(r.trace(), "up(13,15) held=0");
    CHECK(!r.svc.inject({.key = 13, .action = A::tap}));  // locked out from its last edge
    r.core.advance_ms(50);
    CHECK_EQ(r.trace(), "");

    CHECK(static_cast<bool>(r.svc.inject({.key = 10, .action = A::press})));
    r.core.advance_ms(100);
    r.scan(key(1));  // a real key beside it
    r.core.advance_ms(100);
    CHECK(static_cast<bool>(r.svc.inject({.key = 10, .action = A::release})));
    CHECK_EQ(r.trace(), "down(10) held=1 down(11) held=2 up(10,200) held=1");
    CHECK(!r.svc.inject({.key = 11, .action = A::release}));  // a finger holds that one
    CHECK(!r.svc.inject({.key = 2, .action = A::tap}));       // no such number
    CHECK(!r.svc.inject({.key = 255, .action = A::tap}));
}

TEST(keys_matrix_reads_every_switch_alone)
{
    for (unsigned p = 0; p < 35; ++p) {
        SimPort port;
        port.closed = key(p);
        fr::keys::Matrix m(port, 7, 5);
        const auto got = m.scan();
        REQUIRE(got.has_value());
        CHECK_EQ(*got, key(p));
        CHECK_EQ(port.row_levels, 0x80u);  // left at rest: the seven rows low, the eighth line high
    }
}

TEST(keys_matrix_has_no_ghosts)
{
    // Three corners of a rectangle: without diodes the fourth would read as closed too.
    SimPort port;
    port.closed = key(0) | key(1) | key(5);
    fr::keys::Matrix m(port, 7, 5);
    CHECK_EQ(m.scan().value_or(0), key(0) | key(1) | key(5));
    port.closed = key(35) - 1;
    CHECK_EQ(m.scan().value_or(0), key(35) - 1);
}

TEST(keys_matrix_at_rest_any_key_moves_a_column)
{
    SimPort port;
    fr::keys::Matrix m(port, 7, 5);
    REQUIRE(m.rest());
    CHECK_EQ(m.any().value_or(true), false);
    for (unsigned p = 0; p < 35; ++p) {
        port.closed = key(p);
        CHECK_EQ(m.any().value_or(false), true);
    }
}

TEST(keys_matrix_finds_a_shorted_column_and_a_missing_chip)
{
    SimPort port;
    port.shorted = 0x04;
    port.closed = key(0);
    fr::keys::Matrix m(port, 7, 5);
    CHECK_EQ(m.stuck().value_or(0), 0x04u);
    port.shorted = 0;
    CHECK_EQ(m.stuck().value_or(0xFF), 0u);
    CHECK_EQ(port.row_levels, 0x80u);
    for (int n = 0; n < 15; ++n) {  // seven rows, seven reads, the return to rest: any of them may fail
        port.fail_after = n;
        CHECK(!m.scan().has_value());
    }
    port.fail_after = 15;
    CHECK(m.scan().has_value());
}

TEST(keys_matrix_eight_by_eight)
{
    SimPort port;
    port.cols = 8;
    port.closed = key(63) | key(0);
    fr::keys::Matrix m(port, 8, 8);
    CHECK_EQ(m.scan().value_or(0), key(63) | key(0));
    CHECK_EQ(port.row_levels, 0x00u);
}
