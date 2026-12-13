#pragma once
#include "common.hpp"
#include "transport.hpp"
#include <string_view>

namespace alteradores {
bool matches(std::string_view command);
Text menu(const Text& prefix);
void run(const Config& cfg, Transport& wa, const Json& event, const Text& command, const Text& prefix);
}
