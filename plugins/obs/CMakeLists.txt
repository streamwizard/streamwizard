# StreamWizard Live OBS plugin (architecture §11): a thin C shim
# (src/plugin-main.c) over the Rust core (crates/ffi, swirl_core.h), with
# a decoder on OBS's own FFmpeg (src/swirl-decode.c: libavcodec +
# libavutil, and libswresample for the audio resampler src/swirl-resample.c,
# SWIRL-175; found with pkg-config; Ubuntu: libavcodec-dev libavutil-dev
# libswresample-dev, the FFmpeg the PPA's OBS links).
#
# Out-of-tree build against an installed libobs (Linux: the obs-studio
# package of ppa:obsproject/obs-studio, the same OBS the cloud image runs;
# it has the headers and the CMake package. Not libobs-dev: the PPA has
# none, and Ubuntu 24.04's own is 30.0.2):
#
#   cmake -S plugins/obs -B plugins/obs/build -G Ninja -DCMAKE_BUILD_TYPE=Release
#   cmake --build plugins/obs/build
#
# The Rust core is built with cargo (release, host target) unless
# SWIRL_CORE_LIB points at a prebuilt libffi.a. Linux only for now (the
# Windows build is scripts/obs-plugin/windows-cross-build.sh).
#
# Tests (ctest): swirl-media-test (the decoder's pure helpers),
# swirl-conn-test (the connection status and restart backoff),
# swirl-feeds-test (the feed picker, SWIRL-229),
# swirl-decode-test (the decode pipeline on the repository's A/V fixture)
# and swirl-decode-trace-test (the plugin's frame timing trace,
# src/swirl-trace.c, SWIRL-194).

cmake_minimum_required(VERSION 3.22)

set(SWIRL_REPO_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../.." CACHE PATH "repository root")
cmake_path(ABSOLUTE_PATH SWIRL_REPO_ROOT NORMALIZE)

# One version for the whole repo: [workspace.package] version in Cargo.toml.
file(STRINGS "${SWIRL_REPO_ROOT}/Cargo.toml" _swirl_version_line REGEX "^version = \"[0-9]+\\.[0-9]+\\.[0-9]+\"" LIMIT_COUNT 1)
string(REGEX MATCH "[0-9]+\\.[0-9]+\\.[0-9]+" SWIRL_VERSION "${_swirl_version_line}")
if(NOT SWIRL_VERSION)
  message(FATAL_ERROR "no workspace version in ${SWIRL_REPO_ROOT}/Cargo.toml")
endif()

project(streamwizard-live VERSION ${SWIRL_VERSION} LANGUAGES C)

if(NOT CMAKE_SYSTEM_NAME STREQUAL "Linux")
  message(FATAL_ERROR "streamwizard-live: only Linux is supported so far (Windows and macOS later)")
endif()

include(GNUInstallDirs)
find_package(libobs REQUIRED)
# Stats (SWIRL-236): streaming/recording outputs, scene names, studio mode.
find_package(obs-frontend-api REQUIRED)
find_package(Threads REQUIRED)
find_package(PkgConfig REQUIRED)
# libavcodec and libavutil for decoding; libswresample only to resample the
# audio by a few hundred ppm onto its stamps (same format and rate in and
# out, SWIRL-175). No swscale: OBS converts the pictures.
pkg_check_modules(FFMPEG REQUIRED IMPORTED_TARGET libavcodec libavutil libswresample)

# --- Rust core (crates/ffi staticlib) -------------------------------------
#
# The staticlib is called libffi.a, like the system libffi: always link it
# by full path (an IMPORTED location), never as -lffi.

set(SWIRL_CORE_LIB "" CACHE FILEPATH "Prebuilt crates/ffi staticlib (libffi.a); empty = build it with cargo")

if(SWIRL_CORE_LIB)
  if(NOT EXISTS "${SWIRL_CORE_LIB}")
    message(FATAL_ERROR "SWIRL_CORE_LIB=${SWIRL_CORE_LIB} does not exist")
  endif()
  set(_swirl_core_lib "${SWIRL_CORE_LIB}")
else()
  find_program(CARGO cargo REQUIRED)
  set(_swirl_cargo_target_dir "${CMAKE_CURRENT_BINARY_DIR}/cargo")
  set(_swirl_core_lib "${_swirl_cargo_target_dir}/release/libffi.a")
  # Always runs; cargo itself decides whether anything changed.
  # The licence and crate gates (SWIRL-223) run first: a bad
  # dependency stops the build before the core compiles.
  find_program(BASH bash REQUIRED)
  add_custom_target(
    swirl_core_build
    COMMAND "${BASH}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/core-gates.sh"
    COMMAND ${CMAKE_COMMAND} -E env "CARGO_TARGET_DIR=${_swirl_cargo_target_dir}" "${CARGO}" rustc --locked
            --release -p ffi --crate-type staticlib
    WORKING_DIRECTORY "${SWIRL_REPO_ROOT}"
    BYPRODUCTS "${_swirl_core_lib}"
    COMMENT "cargo: crates/ffi staticlib (release)"
    USES_TERMINAL)
endif()

add_library(swirl_core STATIC IMPORTED)
set_target_properties(swirl_core PROPERTIES IMPORTED_LOCATION "${_swirl_core_lib}")
target_include_directories(swirl_core INTERFACE "${SWIRL_REPO_ROOT}/crates/ffi/include")
# `cargo rustc -p ffi --crate-type staticlib -- --print native-static-libs`
# on Linux: -lgcc_s -lutil -lrt -lpthread -lm -ldl -lc.
target_link_libraries(swirl_core INTERFACE gcc_s util rt Threads::Threads m ${CMAKE_DL_LIBS})

# --- Plugin -------------------------------------------------------------

add_library(
  streamwizard-live MODULE
  src/plugin-main.c
  src/swirl-conn.c
  src/swirl-decode.c
  src/swirl-feeds.c
  src/swirl-media.c
  src/swirl-resample.c
  src/swirl-stats.c
  src/swirl-trace.c)
set_target_properties(
  streamwizard-live
  PROPERTIES PREFIX ""
             C_STANDARD 11
             C_STANDARD_REQUIRED ON
             C_VISIBILITY_PRESET hidden)
target_compile_definitions(streamwizard-live PRIVATE SWIRL_PLUGIN_VERSION="${PROJECT_VERSION}")
# Tests only (SWIRL-103): the source setting fault_decode_stall_ms stalls
# a decode thread once. Never in a build that ships.
option(SWIRL_FAULT_INJECTION "Build the plugin with fault injection (tests only)" OFF)
if(SWIRL_FAULT_INJECTION)
  target_compile_definitions(streamwizard-live PRIVATE SWIRL_FAULT_INJECTION)
endif()
target_compile_options(streamwizard-live PRIVATE -Wall -Wextra)
target_link_libraries(streamwizard-live PRIVATE OBS::libobs OBS::obs-frontend-api swirl_core PkgConfig::FFMPEG
                                                Threads::Threads)
# Bundled headers (SWIRL-236): obs-websocket-api.h, util/source-profiler.h.
target_include_directories(streamwizard-live PRIVATE deps)
# Export only the obs_module_* entry points (MODULE_EXPORT in obs-module.h),
# not the Rust core's symbols; drop unused core code; fail at link time,
# not at dlopen, on a missing symbol.
target_link_options(streamwizard-live PRIVATE "LINKER:--exclude-libs,ALL" "LINKER:--gc-sections"
                    "LINKER:--no-undefined")
if(TARGET swirl_core_build)
  add_dependencies(streamwizard-live swirl_core_build)
endif()

# --- Tests -------------------------------------------------------------
# The pure helpers only: libobs and FFmpeg headers for their enums, no
# library calls, so the test links neither.

include(CTest)
if(BUILD_TESTING)
  add_executable(swirl-media-test tests/swirl_media_test.c src/swirl-media.c)
  set_target_properties(swirl-media-test PROPERTIES C_STANDARD 11 C_STANDARD_REQUIRED ON)
  target_compile_options(swirl-media-test PRIVATE -Wall -Wextra)
  target_include_directories(swirl-media-test PRIVATE src
                             $<TARGET_PROPERTY:OBS::libobs,INTERFACE_INCLUDE_DIRECTORIES>
                             $<TARGET_PROPERTY:PkgConfig::FFMPEG,INTERFACE_INCLUDE_DIRECTORIES>)
  target_compile_definitions(swirl-media-test PRIVATE $<TARGET_PROPERTY:OBS::libobs,INTERFACE_COMPILE_DEFINITIONS>)
  # libm: the resampling loop's simulated runs (SWIRL-175).
  target_link_libraries(swirl-media-test PRIVATE m)
  add_test(NAME swirl-media-test COMMAND swirl-media-test)

  # The plugin connection's status and restart backoff (SWIRL-130): no
  # libobs at all.
  add_executable(swirl-conn-test tests/swirl_conn_test.c src/swirl-conn.c)
  set_target_properties(swirl-conn-test PROPERTIES C_STANDARD 11 C_STANDARD_REQUIRED ON)
  target_compile_options(swirl-conn-test PRIVATE -Wall -Wextra)
  target_include_directories(swirl-conn-test PRIVATE src "${SWIRL_REPO_ROOT}/crates/ffi/include")
  add_test(NAME swirl-conn-test COMMAND swirl-conn-test "${CMAKE_CURRENT_SOURCE_DIR}/data/locale/en-US.ini")

  # The feed picker (src/swirl-feeds.c, SWIRL-229): real libobs properties,
  # the core's swirl_feeds_* stubbed by the test.
  add_executable(swirl-feeds-test tests/swirl_feeds_test.c src/swirl-feeds.c)
  set_target_properties(swirl-feeds-test PROPERTIES C_STANDARD 11 C_STANDARD_REQUIRED ON)
  target_compile_options(swirl-feeds-test PRIVATE -Wall -Wextra)
  target_include_directories(swirl-feeds-test PRIVATE src "${SWIRL_REPO_ROOT}/crates/ffi/include")
  target_link_libraries(swirl-feeds-test PRIVATE OBS::libobs)
  add_test(NAME swirl-feeds-test COMMAND swirl-feeds-test "${CMAKE_CURRENT_SOURCE_DIR}/data/locale/en-US.ini")

  # The stats arithmetic (src/swirl-stats.h, SWIRL-236): no libobs at all.
  add_executable(swirl-stats-test tests/swirl_stats_test.c)
  set_target_properties(swirl-stats-test PROPERTIES C_STANDARD 11 C_STANDARD_REQUIRED ON)
  target_compile_options(swirl-stats-test PRIVATE -Wall -Wextra)
  target_include_directories(swirl-stats-test PRIVATE src)
  add_test(NAME swirl-stats-test COMMAND swirl-stats-test)

  # The decode pipeline on the repository's H.264/AAC fixture, against the
  # real libobs and FFmpeg; the test defines obs_source_output_video/_audio,
  # and its audio stubs drive a model of OBS's audio path
  # (tests/obs_audio_model.c, SWIRL-184/103); the audio resampler with the
  # real libswresample (SWIRL-175).
  add_executable(swirl-decode-test tests/swirl_decode_test.c tests/obs_audio_model.c src/swirl-decode.c
                                   src/swirl-media.c src/swirl-resample.c src/swirl-trace.c)
  set_target_properties(swirl-decode-test PROPERTIES C_STANDARD 11 C_STANDARD_REQUIRED ON)
  target_compile_options(swirl-decode-test PRIVATE -Wall -Wextra)
  target_compile_definitions(swirl-decode-test PRIVATE SWIRL_FAULT_INJECTION)
  target_include_directories(swirl-decode-test PRIVATE src "${SWIRL_REPO_ROOT}/crates/ffi/include")
  target_link_libraries(swirl-decode-test PRIVATE OBS::libobs PkgConfig::FFMPEG Threads::Threads m)
  add_test(NAME swirl-decode-test COMMAND swirl-decode-test "${SWIRL_REPO_ROOT}/crates/ingest/tests/fixtures")
  # The frame timing trace (SWIRL-194 part B, src/swirl-trace.c): the same
  # program in its --trace mode, files under the build directory.
  add_test(NAME swirl-decode-trace-test COMMAND swirl-decode-test "${SWIRL_REPO_ROOT}/crates/ingest/tests/fixtures"
                                                --trace "${CMAKE_CURRENT_BINARY_DIR}/trace-test")
endif()

# Layout of the PPA's OBS (and the cloud image): the module in
# <libdir>/obs-plugins, its data in <datadir>/obs/obs-plugins/<module>.
# With CMAKE_INSTALL_PREFIX=/usr on Debian/Ubuntu, <libdir> is
# lib/x86_64-linux-gnu.
install(TARGETS streamwizard-live LIBRARY DESTINATION "${CMAKE_INSTALL_LIBDIR}/obs-plugins")
install(DIRECTORY data/ DESTINATION "${CMAKE_INSTALL_DATAROOTDIR}/obs/obs-plugins/streamwizard-live")
# The plugin is GPL-2.0-or-later (SWIRL-153): licence text and notice go
# with every install (<datadir>/doc/streamwizard-live/).
install(FILES LICENSE NOTICE.md DESTINATION "${CMAKE_INSTALL_DOCDIR}")
