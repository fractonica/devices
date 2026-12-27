// L1 keyboard contract (design terminal-t1 D10): a driver reports which switches are closed, KeysService does the rest.
#pragma once

#include <cstdint>

#include "fr/base.hpp"
#include "fr/core/core.hpp"
#include "fr/hal/selftest.hpp"

namespace fr::hal {

/** Switches of one keyboard at most: a scan is one 64-bit word. */
inline constexpr uint8_t kMaxSwitches = 64;

/** Implemented by KeysService; called on the core task. */
class KeysSink
{
public:
    /** Bit (row x columns + column) is set while that switch is closed; `at` is when the scan that saw it was made. */
    virtual void on_keys(uint64_t closed, TimeUs at) = 0;

protected:
    ~KeysSink() = default;
};

/** A key matrix, on expanders, bare pins or anything else that knows its switches one by one. */
class KeysSource
{
public:
    /**
     * Starts scanning. Afterwards `sink` hears, on the core task, the first scan whatever it says, then every change,
     * bounces included.
     */
    virtual Status init(Core &core, KeysSink &sink) = 0;
    virtual uint8_t rows() const = 0;
    virtual uint8_t columns() const = 0;
    virtual Selftest selftest() = 0;

protected:
    ~KeysSource() = default;
};

}  // namespace fr::hal
