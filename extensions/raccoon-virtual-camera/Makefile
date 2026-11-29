SHELL := /bin/bash

BUILD_DIR := build
DYLIB := $(BUILD_DIR)/libraccoon_obs_camera_bridge.dylib
SRC := Sources/obs_camera_bridge.m

CC := xcrun clang
CFLAGS := -arch arm64 -arch x86_64 -O2 -mmacosx-version-min=13.0 -fobjc-arc -Wall -Wextra
FRAMEWORKS := -framework Foundation -framework AVFoundation

.PHONY: all bridge verify clean

all: bridge

bridge: $(DYLIB)

$(DYLIB): $(SRC)
	@mkdir -p "$(BUILD_DIR)"
	$(CC) $(CFLAGS) -dynamiclib \
		-install_name "@rpath/libraccoon_obs_camera_bridge.dylib" \
		"$(SRC)" -o "$(DYLIB)" $(FRAMEWORKS)
	@codesign --force --sign - "$(DYLIB)"
	@echo "Built universal $(DYLIB)"

verify: bridge
	python3 scripts/verify_shardx_obs.py --dylib "$(DYLIB)"

clean:
	@rm -rf "$(BUILD_DIR)"
