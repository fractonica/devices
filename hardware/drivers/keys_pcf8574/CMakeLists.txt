# keys_pcf8574 (design terminal-t1 D9): hal::KeysSource on two PCF8574 over fr_core's shared I2C bus. Drivers are the only
# code that includes driver/*.h (spec 03 §3.2); the scan itself is fr_core's IDF-free fr/keys/matrix.hpp.
idf_component_register(SRCS "src/keys_pcf8574.cpp"
                       INCLUDE_DIRS "include"
                       REQUIRES fr_core
                       PRIV_REQUIRES esp_driver_i2c esp_driver_gpio esp_timer)
