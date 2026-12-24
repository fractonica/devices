# pcm5102a (design thumper-t1 D4): hal::AudioSink on i2s_amp's I2sAmp with 64 fs slots and the rates the PCM5102A's
# PLL locks to. It touches no IDF driver itself: i2s_amp does.
idf_component_register(SRCS "src/pcm5102a.cpp"
                       INCLUDE_DIRS "include"
                       REQUIRES fr_core i2s_amp)
