#pragma once
#include "common.hpp"
#include "transport.hpp"

class Games {
    const Config& cfg;
    Transport& wa;
    void execute(const Json& event, const Text& command, const Text& argument, const Text& prefix, bool enabled);
public:
    Games(const Config& cfg, Transport& wa) : cfg(cfg), wa(wa) {}
    static bool matches(const Text& command);
    bool dispatch(const Json& event, const Text& command, const Text& argument, const Text& prefix, bool enabled);
    void move(const Json& event, const Text& text, bool enabled);
};
