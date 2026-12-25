cmake_minimum_required(VERSION 3.22.1)
project(tpbus_ride_matcher C)
add_library(tpbus_ride_matcher SHARED matcher.c passed.c android.c)
target_compile_features(tpbus_ride_matcher PRIVATE c_std_99)
target_link_libraries(tpbus_ride_matcher m)
# Android 15+ devices may use 16 KiB pages. NDK r27 needs explicit flexible page alignment.
target_link_options(tpbus_ride_matcher PRIVATE "-Wl,-z,max-page-size=16384")
