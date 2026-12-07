cmake_minimum_required(VERSION 3.22.1)
project(tpbus_frame_stamp CXX)
# Header-only prefab module shipped in the pinned org.maplibre.gl:android-sdk-opengl AAR.
find_package(MapLibreAndroid REQUIRED CONFIG)
add_library(tpbus_frame_stamp SHARED frame_stamp.cpp)
target_compile_features(tpbus_frame_stamp PRIVATE cxx_std_17)
target_link_libraries(tpbus_frame_stamp PRIVATE MapLibreAndroid::maplibre EGL)
# Android 15+ devices may use 16 KiB pages. NDK r27 needs explicit flexible page alignment.
target_link_options(tpbus_frame_stamp PRIVATE "-Wl,-z,max-page-size=16384")
# No exceptions/RTTI and no global operator new or guarded statics: libc++abi stays unlinked (~250 KB/ABI).
target_compile_options(tpbus_frame_stamp PRIVATE -fno-exceptions -fno-rtti -ffunction-sections -fdata-sections)
target_link_options(tpbus_frame_stamp PRIVATE "-Wl,--gc-sections")
