// keys_pcf8574 (design terminal-t1 D9): see include/fr/drv/keys_pcf8574.hpp.
#include "fr/drv/keys_pcf8574.hpp"

#include <cinttypes>
#include <cstdio>

#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "fr/platform/gpio_isr.hpp"
#include "fr/platform/i2c_bus.hpp"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

namespace fr::drv {
namespace {

constexpr const char *TAG = "keys";
constexpr int kTimeoutMs = 20;  // one or two bytes: 0.2 ms at 100 kHz

TickType_t ticks(uint32_t ms)
{
    const TickType_t t = pdMS_TO_TICKS(ms);
    return t > 0 ? t : 1;
}

class Lock
{
public:
    explicit Lock(void *m) : m_(static_cast<SemaphoreHandle_t>(m)) { xSemaphoreTake(m_, portMAX_DELAY); }
    ~Lock() { xSemaphoreGive(m_); }
    Lock(const Lock &) = delete;
    Lock &operator=(const Lock &) = delete;

private:
    SemaphoreHandle_t m_;
};

}  // namespace

Status KeysPcf8574::init(Core &core, hal::KeysSink &sink)
{
    if (task_ != nullptr) {
        return {};
    }
    if (cfg_.row_address == cfg_.column_address) {
        return std::unexpected(Err::invalid_args);
    }
    core_ = &core;
    sink_ = &sink;
    const auto rows = platform::i2c_device(cfg_.sda, cfg_.scl, cfg_.row_address, cfg_.khz);
    if (!rows) {
        return std::unexpected(rows.error());
    }
    const auto columns = platform::i2c_device(cfg_.sda, cfg_.scl, cfg_.column_address, cfg_.khz);
    if (!columns) {
        return std::unexpected(columns.error());
    }
    row_dev_ = *rows;
    column_dev_ = *columns;
    mutex_ = xSemaphoreCreateMutex();
    TaskHandle_t t = nullptr;
    if (mutex_ == nullptr || xTaskCreate(&KeysPcf8574::task_main, "fr_keys", kStackBytes, this, kTaskPriority, &t) != pdPASS) {
        ESP_LOGE(TAG, "cannot create the task");
        return std::unexpected(Err::failed);
    }
    if (cfg_.irq >= 0) {
        const auto pin = static_cast<gpio_num_t>(cfg_.irq);
        gpio_config_t io = {};
        io.pin_bit_mask = 1ULL << cfg_.irq;
        io.mode = GPIO_MODE_INPUT;
        io.pull_up_en = GPIO_PULLUP_ENABLE;  // INT is open drain, and not every module pulls it up
        io.pull_down_en = GPIO_PULLDOWN_DISABLE;
        io.intr_type = GPIO_INTR_DISABLE;  // enabled below, once the handler is in place
        task_ = t;  // before the handler: the ISR notifies it
        if (gpio_config(&io) != ESP_OK || !platform::gpio_isr_service(0) || gpio_isr_handler_add(pin, &KeysPcf8574::isr, this) != ESP_OK ||
            gpio_set_intr_type(pin, GPIO_INTR_NEGEDGE) != ESP_OK || gpio_intr_enable(pin) != ESP_OK) {
            ESP_LOGW(TAG, "INT GPIO%d: no interrupt, the columns are polled", cfg_.irq);
            irq_ok_ = false;
        }
    } else {
        irq_ok_ = false;
    }
    task_ = t;
    return {};
}

void IRAM_ATTR KeysPcf8574::isr(void *arg)
{
    auto *self = static_cast<KeysPcf8574 *>(arg);
    self->interrupts_.fetch_add(1, std::memory_order_relaxed);
    BaseType_t woken = pdFALSE;
    vTaskNotifyGiveFromISR(static_cast<TaskHandle_t>(self->task_), &woken);
    portYIELD_FROM_ISR(woken);
}

void KeysPcf8574::task_main(void *arg)
{
    static_cast<KeysPcf8574 *>(arg)->loop();
}

void KeysPcf8574::loop()
{
    bool logged_absent = false;
    uint8_t missed = 0;
    bool woken = true;  // whether INT, not the safety net, ended the last sleep
    for (;;) {
        if (!present_) {
            // Asked with a probe, which stays quiet in the log: a keyboard not plugged in yet is no error.
            if (!answers(cfg_.row_address) || !answers(cfg_.column_address)) {
                if (!logged_absent) {
                    logged_absent = true;
                    ESP_LOGW(TAG, "no keyboard yet: 0x%02X %s, 0x%02X %s (SDA GPIO%u, SCL GPIO%u)", cfg_.row_address,
                             answers(cfg_.row_address) ? "answers" : "silent", cfg_.column_address,
                             answers(cfg_.column_address) ? "answers" : "silent", cfg_.sda, cfg_.scl);
                }
                vTaskDelay(ticks(kAbsentMs));
                continue;
            }
            ESP_LOGI(TAG, "keyboard at 0x%02X and 0x%02X, %u x %u", cfg_.row_address, cfg_.column_address, cfg_.rows, cfg_.columns);
            logged_absent = false;
            present_ = true;
        }
        // Forget INT edges up to here, then look: a key that moves after the look raises a new one.
        woken = ulTaskNotifyTake(pdTRUE, 0) > 0 || woken;
        bool busy = false;
        if (!look(busy)) {
            errors_.fetch_add(1, std::memory_order_relaxed);
            ESP_LOGW(TAG, "the keyboard stopped answering");
            present_ = false;
            if (posted_ != 0) {
                post(0, esp_timer_get_time());
            }
            vTaskDelay(ticks(50));
            continue;
        }
        if (busy && !woken && irq_ok_ && ++missed >= kMissedMax) {
            irq_ok_ = false;
            ESP_LOGW(TAG, "keys go down but INT GPIO%d never falls (wire?): the columns are polled from now on", cfg_.irq);
        }
        if (busy) {
            woken = true;  // said once per press
            vTaskDelay(ticks(cfg_.scan_ms));
        } else if (irq_ok_) {
            woken = ulTaskNotifyTake(pdTRUE, ticks(kIdleMs)) > 0;
            if (woken) {
                missed = 0;
            }
        } else {
            vTaskDelay(ticks(cfg_.scan_ms));
        }
    }
}

bool KeysPcf8574::look(bool &busy)
{
    const Lock lock(mutex_);
    const TimeUs at = esp_timer_get_time();
    if (!matrix_.rest()) {
        return false;
    }
    const auto any = matrix_.any();
    if (!any) {
        return false;
    }
    uint64_t closed = 0;
    if (*any) {
        const auto scan = matrix_.scan();
        if (!scan) {
            return false;
        }
        closed = *scan;
    }
    if (closed != posted_ || !any_posted_) {
        post(closed, at);
    }
    busy = *any || posted_ != closed;
    return true;
}

void KeysPcf8574::post(uint64_t closed, TimeUs at)
{
    if (core_->post([this, closed, at] { sink_->on_keys(closed, at); })) {
        posted_ = closed;
        any_posted_ = true;
    }
}

bool KeysPcf8574::answers(uint8_t address) const
{
    const auto bus = platform::i2c_bus(cfg_.sda, cfg_.scl);
    return bus && i2c_master_probe(*bus, address, kTimeoutMs) == ESP_OK;
}

bool KeysPcf8574::write_rows(uint8_t levels)
{
    return i2c_master_transmit(row_dev_, &levels, 1, kTimeoutMs) == ESP_OK;
}

std::optional<uint8_t> KeysPcf8574::read_columns()
{
    // Its lines are inputs since power-up (all high) and are never written: a write would only repeat that.
    uint8_t levels = 0;
    if (i2c_master_receive(column_dev_, &levels, 1, kTimeoutMs) != ESP_OK) {
        return std::nullopt;
    }
    return levels;
}

hal::Selftest KeysPcf8574::selftest()
{
    if (task_ == nullptr) {
        return {false, "not initialized"};
    }
    const Lock lock(mutex_);
    if (!answers(cfg_.row_address) || !answers(cfg_.column_address)) {
        // Which addresses do answer says what is wrong: none (power, SDA and SCL swapped), one (its A0 pad), 0x38 up (the
        // PCF8574A, same chip at other addresses).
        int n = std::snprintf(detail_, sizeof(detail_), "want 0x%02X and 0x%02X, answering:", cfg_.row_address, cfg_.column_address);
        bool found = false;
        for (uint8_t a = 0x20; a < 0x40 && n < static_cast<int>(sizeof(detail_)) - 6; ++a) {
            if ((a & 0x18) != 0x00 && (a & 0x18) != 0x18) {
                continue;  // 0x28-0x37: no PCF8574
            }
            if (answers(a)) {
                found = true;
                n += std::snprintf(detail_ + n, sizeof(detail_) - static_cast<size_t>(n), " 0x%02X", a);
            }
        }
        if (!found) {
            std::snprintf(detail_ + n, sizeof(detail_) - static_cast<size_t>(n), " none (power? SDA and SCL?)");
        }
        return {false, detail_};
    }
    const auto stuck = matrix_.stuck();
    if (!stuck) {
        return {false, "an expander stopped answering"};
    }
    if (*stuck != 0) {
        std::snprintf(detail_, sizeof(detail_), "columns 0x%02X low with no row driven: shorted to ground?", *stuck);
        return {false, detail_};
    }
    std::snprintf(detail_, sizeof(detail_), "both expanders answer, no column stuck, INT %s, %" PRIu32 " interrupts, %" PRIu32 " losses",
                  cfg_.irq < 0 ? "not wired" : irq_ok_ ? "in use" : "does not fall (polling)", interrupts_.load(), errors_.load());
    return {true, detail_};
}

}  // namespace fr::drv
