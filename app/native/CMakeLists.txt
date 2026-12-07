cmake_minimum_required(VERSION 3.22.1)
project(tpbus_native C CXX)
# Android app native libraries (Gradle externalNativeBuild entry point).
add_subdirectory(ride-reminder)
add_subdirectory(frame-stamp)
