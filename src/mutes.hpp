#pragma once
#include "common.hpp"

namespace mutes {
bool active(const Json& entries, const std::vector<Text>& ids);
void prune(Json& entries);
std::vector<Text> targets(const Json& event);
Text arguments(const Text& input, const std::vector<Text>& mentions);
int64_t minutes(const Text& input);
Text duration(int64_t minutes);
int64_t now();
}
