#pragma once
#include "common.hpp"
#include <optional>

namespace warnings {

struct StrikeResult {
    bool ok{};
    bool duplicate{};
    uint64_t count{};
    std::vector<Text> ids;
};

struct ReductionResult {
    bool ok{};
    uint64_t removed{};
    uint64_t remaining{};
};

bool contains(const Text& message, const Json& entries);
std::vector<Text> addWords(Json& entries, const Text& input);
std::vector<Text> removeWords(Json& entries, const Text& input);
std::vector<Text> addPhrases(Json& entries, const Text& input);
std::vector<Text> removePhrases(Json& entries, const Text& input);

uint64_t limit(const Json& policy);
uint64_t count(const Json& policy, const std::vector<Text>& ids);
StrikeResult add(Json& policy, const std::vector<Text>& ids, const Text& messageId);
ReductionResult remove(Json& policy, const std::vector<Text>& ids,
                       std::optional<uint64_t> amount = std::nullopt);

} // namespace warnings
