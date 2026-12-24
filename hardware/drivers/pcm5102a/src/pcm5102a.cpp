// pcm5102a (design thumper-t1 D4): the rates the DAC's PLL locks to in front of i2s_amp's channel. The host suite
// builds this file over firmware/test/host/shim (FR_HOST_SHIM), with i2s_amp's.
#include "fr/drv/pcm5102a.hpp"

namespace fr::drv {

Status Pcm5102a::start(uint32_t sample_hz)
{
    if (!rate_locks(sample_hz)) {
        // 8 and 22.05 kHz: no PLL setting in TI's table; the DAC would stay silent or play noise.
        return std::unexpected(Err::invalid_args);
    }
    return amp_.start(sample_hz);
}

hal::Selftest Pcm5102a::selftest()
{
    // A DAC cannot be read back either: the channel exists (and XSMT, if wired, took its level).
    const hal::Selftest s = amp_.selftest();
    if (!s.ok) {
        return {false, "pcm5102a: no TX channel"};
    }
    return {true, amp_.sample_hz() != 0 ? "pcm5102a: playing" : "pcm5102a: TX channel ready (64 fs)"};
}

}  // namespace fr::drv
