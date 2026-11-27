# pixels_ws2812 (design pixels-p1 D9): hal::PixelOutput on a chain of WS2812s through espressif/led_strip (RMT).
# led_strip comes from idf_component.yml as a private requirement; the public header only forward-declares its handle.
idf_component_register(SRCS "src/pixels_ws2812.cpp"
                       INCLUDE_DIRS "include"
                       REQUIRES fr_core
                       PRIV_REQUIRES esp_driver_gpio esp_driver_rmt)
