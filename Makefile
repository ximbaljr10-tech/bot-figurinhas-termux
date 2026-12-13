CXX ?= g++
CPPFLAGS += -Ivendor
CXXFLAGS += -std=c++20 -O2 -Wall -Wextra -Wpedantic -pthread
ifneq (,$(findstring android,$(shell $(CXX) -dumpmachine)))
CXXFLAGS += -fexperimental-library
SPAWN_LIBS := -landroid-spawn
endif

SOURCES := $(filter-out src/webp.cpp src/webp_video.cpp,$(wildcard src/*.cpp))
OBJECTS := $(SOURCES:src/%.cpp=build/%.o)

GAME_OBJECTS := $(patsubst games/%.cpp,build/game_%.o,$(wildcard games/*.cpp))

all: build/yeste-cpp build/yeste-webp build/yeste-webp-video build/yeste-games

build:
	mkdir -p $@

build/%.o: src/%.cpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -MMD -MP -c $< -o $@

build/yeste-cpp: $(OBJECTS)
	$(CXX) $(CXXFLAGS) $^ -lcurl -lcrypto $(SPAWN_LIBS) $$(pkg-config --libs libwebpmux libwebp sqlite3) -o $@

build/yeste-webp: src/webp.cpp | build
	$(CXX) $(CXXFLAGS) $< $$(pkg-config --libs libwebp libwebpdemux libwebpmux) -o $@

build/yeste-webp-video: src/webp_video.cpp | build
	$(CXX) $(CXXFLAGS) $< $$(pkg-config --libs libwebp libwebpmux) -o $@

build/game_%.o: games/%.cpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -MMD -MP -c $< -o $@

build/yeste-games: $(GAME_OBJECTS) build/common.o
	$(CXX) $(CXXFLAGS) $^ -lcrypto $(SPAWN_LIBS) -o $@

-include $(OBJECTS:.o=.d) $(GAME_OBJECTS:.o=.d)
.PHONY: all
