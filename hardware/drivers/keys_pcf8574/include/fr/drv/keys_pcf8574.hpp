// keys_pcf8574 (design terminal-t1 D9; spec 07 §7.8): hal::KeysSource on a diode matrix behind two PCF8574.
#pragma once

#include <atomic>
#include <cstdint>
#include <optional>

#include "fr/core/core.hpp"
#include "fr/hal/keys.hpp"
#include "fr/keys/matrix.hpp"

struct i2c_master_dev_t;

namespace fr::drv {

/**
 * One expander's lines are the rows, the other's the columns: a PCF8574 has eight, and this way the columns' INT says
 * that a key went down. The scanning runs on the driver's own task, because a scan is about 3 ms of I2C at the chip's
 * 100 kHz: the core task only gets the result.
 *
 * At rest every row is low and the task sleeps until INT falls (or kIdleMs pass: a safety net, which also writes the
 * rows again in case an expander lost its supply). While a key is down it scans every scan_ms. A scan that differs from
 * the last one posted goes to the core task; when its queue is full the next round tries again.
 *
 * An expander that does not answer never fails init: the task looks for it every kAbsentMs, and selftest says which
 * address is silent and which ones answer. Keys that were down when an expander vanished come up. An INT line that is
 * bound but never falls (kMissedMax keys found without it) is reported and the columns are polled instead.
 */
class KeysPcf8574 final : public hal::KeysSource
{
public:
    // Field order and defaults follow driver.yaml `config:`. An INT that is not wired is -1.
    struct Config {
        uint8_t sda = 0;
        uint8_t scl = 0;
        int8_t irq = -1;
        uint8_t rows = 8;
        uint8_t columns = 8;
        uint8_t row_address = 0x20;
        uint8_t column_address = 0x21;
        uint16_t khz = 100;
        uint8_t scan_ms = 5;
    };

    explicit KeysPcf8574(const Config &cfg) : cfg_(cfg), port_{*this}, matrix_(port_, cfg.rows, cfg.columns) {}

    Status init(Core &core, hal::KeysSink &sink) override;
    uint8_t rows() const override { return cfg_.rows; }
    uint8_t columns() const override { return cfg_.columns; }
    /** Drives no row and looks at the columns: one that is low then is shorted or wired the wrong way round. */
    hal::Selftest selftest() override;

private:
    static constexpr uint32_t kStackBytes = 3072;
    static constexpr uint32_t kTaskPriority = 10;
    static constexpr uint32_t kIdleMs = 250;
    static constexpr uint32_t kAbsentMs = 3000;
    static constexpr uint8_t kMissedMax = 3;

    /** fr::keys::Matrix's port. */
    struct Port {
        KeysPcf8574 &d;
        bool rows(uint8_t levels) { return d.write_rows(levels); }
        std::optional<uint8_t> columns() { return d.read_columns(); }
    };

    static void task_main(void *arg);
    static void isr(void *arg);
    void loop();
    /** One look at the matrix; false when an expander did not answer. `busy`: a key is down, look again soon. */
    bool look(bool &busy);
    void post(uint64_t closed, TimeUs at);
    bool answers(uint8_t address) const;
    bool write_rows(uint8_t levels);
    std::optional<uint8_t> read_columns();

    Config cfg_;
    Port port_;
    keys::Matrix<Port> matrix_;
    i2c_master_dev_t *row_dev_ = nullptr;
    i2c_master_dev_t *column_dev_ = nullptr;
    Core *core_ = nullptr;
    hal::KeysSink *sink_ = nullptr;
    void *task_ = nullptr;   // TaskHandle_t
    void *mutex_ = nullptr;  // SemaphoreHandle_t: the matrix is the task's, except while selftest looks at it

    uint64_t posted_ = 0;    // the newest scan the core task got
    bool any_posted_ = false;
    std::atomic<bool> present_{false};
    std::atomic<bool> irq_ok_{true};
    std::atomic<uint32_t> errors_{0};
    std::atomic<uint32_t> interrupts_{0};
    char detail_[128] = {};
};

}  // namespace fr::drv
