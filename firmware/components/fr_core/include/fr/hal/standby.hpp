// hal::Standby (design sleep-key-s1): a node that sleeps until a key is pressed. Light sleep, so any GPIO can wake it,
// then a restart: the wake is a fresh boot. The ESP runtime implements it (fr::core::standby(), core.cpp and
// esp_power.cpp); the host suite fakes it. Every call is for the core task.
#pragma once

#include <cstdint>

namespace fr::hal {

class Standby
{
public:
    /** This boot followed a standby that a key ended. */
    virtual bool woken() const = 0;
    /** A firmware update runs or is not confirmed yet: a sleep now would cut it short, or roll it back. */
    virtual bool busy() const = 0;
    /**
     * BYE `sleep` on every hub session; then, once it has gone out, sleep until GPIO `wake_low` reads low, and restart.
     * The GPIOs in `hold` keep their levels meanwhile. Returns at once; the node restarts whatever happens.
     */
    virtual void enter(int wake_low, uint64_t hold) = 0;

protected:
    ~Standby() = default;
};

}  // namespace fr::hal
