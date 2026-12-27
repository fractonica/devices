// A diode matrix behind two 8-bit quasi-bidirectional ports (PCF8574), without IDF (design terminal-t1 D9, D10): the host
// suite runs it on a simulated matrix, hardware/drivers/keys_pcf8574 on I2C.
//
// Rows are outputs, columns inputs with the port's own weak pull-up. A switch and its diode (cathode to the row) pull
// their column low while their row is low, so a scan pulls one row low at a time. At rest every row is low: any key
// then pulls a column low, which the column port reports on its INT line.
#pragma once

#include <cstdint>
#include <optional>

namespace fr::keys {

/** Bits of a port that are wired: the lowest n. */
constexpr uint8_t lines(uint8_t n)
{
    return n >= 8 ? 0xFF : static_cast<uint8_t>((1u << n) - 1u);
}

/**
 * `Port` has `bool rows(uint8_t levels)` and `std::optional<uint8_t> columns()`, both false/empty when the chip did not
 * answer. An unwired line of either port stays high.
 */
template <class Port>
class Matrix
{
public:
    Matrix(Port &port, uint8_t rows, uint8_t columns) : port_(port), rows_(rows), columns_(columns) {}

    /** The closed switches, bit (row x columns + column); empty when a chip did not answer. The rows are left at rest. */
    std::optional<uint64_t> scan()
    {
        uint64_t closed = 0;
        for (uint8_t r = 0; r < rows_; ++r) {
            if (!port_.rows(static_cast<uint8_t>(~(1u << r)))) {
                return std::nullopt;
            }
            const auto low = low_columns();
            if (!low) {
                return std::nullopt;
            }
            closed |= static_cast<uint64_t>(*low) << (r * columns_);
        }
        if (!rest()) {
            return std::nullopt;
        }
        return closed;
    }

    /** Every wired row low: from here any key moves a column. */
    bool rest() { return port_.rows(static_cast<uint8_t>(~lines(rows_))); }

    /** At rest: whether some key is down. Reading the columns also ends the port's INT. Empty: no answer. */
    std::optional<bool> any()
    {
        const auto low = low_columns();
        if (!low) {
            return std::nullopt;
        }
        return *low != 0;
    }

    /** Columns that are low with no row driven: shorted to ground, or a diode or wire on the wrong side. */
    std::optional<uint8_t> stuck()
    {
        if (!port_.rows(0xFF)) {
            return std::nullopt;
        }
        const auto low = low_columns();
        if (!rest()) {
            return std::nullopt;
        }
        return low;
    }

private:
    std::optional<uint8_t> low_columns()
    {
        const auto levels = port_.columns();
        if (!levels) {
            return std::nullopt;
        }
        return static_cast<uint8_t>(~*levels & lines(columns_));
    }

    Port &port_;
    uint8_t rows_;
    uint8_t columns_;
};

}  // namespace fr::keys
