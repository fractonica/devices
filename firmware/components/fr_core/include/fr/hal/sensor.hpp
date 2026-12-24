// L1 sensor contract (design phone-p1 D2): something measured as a few numbers with one time. A driver says what its
// channels are, runs at the rate it is asked for and hands over each sample; SensorService does everything else. Its
// numbers are whole ones in the unit of the channel's quantity (schema/capabilities/sensor.cap.yaml).
#pragma once

#include <cstddef>
#include <cstdint>
#include <span>

#include "fr/base.hpp"
#include "fr/core/core.hpp"
#include "fr/hal/access.hpp"
#include "fr/hal/selftest.hpp"

namespace fr::hal {

/** A driver's channels, and so a sample's numbers, are at most this many. */
inline constexpr size_t kSensorChannelsMax = 16;
/** A channel that has no value now (a phone indoors knows no height). */
inline constexpr int32_t kSensorNoValue = INT32_MIN;

/** fr.sensor's Quantity, the same numbers: it fixes the unit. */
enum class Quantity : uint8_t {
    number = 0,
    acceleration = 1,    // mm/s2, gravity included
    turn_rate = 2,       // 1e-3 degree/s
    angle = 3,           // 1e-3 degree
    magnetic_field = 4,  // nT
    pressure = 5,        // mPa
    length = 6,          // mm
    position = 7,        // 1e-7 degree
    speed = 8,           // mm/s
    illuminance = 9,     // mlx
    near = 10,           // 1 or 0
    temperature = 11,    // 1e-3 degree Celsius
    humidity = 12,       // 1e-3 per cent
};
inline constexpr uint8_t kQuantities = 13;

struct SensorChannel {
    /** a-z, 0-9 and _, a letter first; the names of a sensor with a space between them are at most 127 bytes. */
    const char *name;
    Quantity quantity;
};

/** Implemented by SensorService. */
class SensorSink
{
public:
    /** One sample, taken at `at`: a number for each channel, in their order. One task at a time, any task; never blocks
     * for long. A sensor that only knows changes (something close to the screen) may hand over those alone. */
    virtual void on_sample(TimeUs at, std::span<const int32_t> values) = 0;

protected:
    ~SensorSink() = default;
};

class SensorSource
{
public:
    /** `sink` outlives the source's samples: none comes after run(0, ...) at the service's end. */
    virtual Status init(Core &core, SensorSink &sink) = 0;
    /** The same ones for as long as the node runs. */
    virtual std::span<const SensorChannel> channels() const = 0;
    /** The most samples a second it gives, at least 1. */
    virtual uint16_t max_hz() const = 0;
    /**
     * Measure this often from now on; 0: rest. `streaming` says whether somebody takes every sample, or only the newest
     * one now and then. Core task. A failure ends the stream that asked.
     */
    virtual Status run(uint16_t rate_hz, bool streaming) = 0;
    /** Any task. */
    virtual Access access() const { return Access::open; }
    virtual Selftest selftest() = 0;

protected:
    ~SensorSource() = default;
};

}  // namespace fr::hal
