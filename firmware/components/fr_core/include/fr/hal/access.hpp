// Whether a camera, a microphone, a sensor, a lamp or a vibration may be used now (design phone-p1 D13, D16). A board's always may: a phone's belongs to
// a person, who can switch it off for the fleet, and to its app, which needs it for itself at times.
#pragma once

#include <cstdint>

namespace fr::hal {

/**
 * What a driver answers on any task, at any time, and the capability's property `access` (the same numbers):
 *   open   it may be started. What every board's driver says.
 *   off    switched off by the person who holds the device: a start is UNSUPPORTED, and a stream that runs ends
 *          `stopped`.
 *   taken  the device uses it itself for a while: a start is BUSY, and a stream that runs ends `interrupted`.
 * A lamp goes out and a vibration ends `stopped` with either.
 */
enum class Access : uint8_t { open = 0, off = 1, taken = 2 };

}  // namespace fr::hal
