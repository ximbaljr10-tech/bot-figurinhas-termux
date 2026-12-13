#include "warnings.hpp"
#include <algorithm>
#include <cctype>
#include <cstdint>
#include <limits>
#include <set>

namespace warnings {
namespace {
struct Token {
    Text value;
    bool separatedBySpace{};
};

std::vector<uint32_t> decode(const Text& value) {
    std::vector<uint32_t> out;
    for (size_t i = 0; i < value.size();) {
        const auto first = static_cast<unsigned char>(value[i]);
        if (first < 0x80) { out.push_back(first); ++i; continue; }
        size_t length = first >= 0xF0 ? 4 : first >= 0xE0 ? 3 : first >= 0xC2 ? 2 : 1;
        if (length == 1 || i + length > value.size()) { out.push_back(first); ++i; continue; }
        uint32_t cp = first & (length == 2 ? 0x1F : length == 3 ? 0x0F : 0x07);
        bool valid = true;
        for (size_t j = 1; j < length; ++j) {
            const auto next = static_cast<unsigned char>(value[i + j]);
            if ((next & 0xC0) != 0x80) { valid = false; break; }
            cp = (cp << 6) | (next & 0x3F);
        }
        if (!valid) { out.push_back(first); ++i; continue; }
        out.push_back(cp);
        i += length;
    }
    return out;
}

void encode(uint32_t cp, Text& out) {
    if (cp <= 0x7F) out.push_back(static_cast<char>(cp));
    else if (cp <= 0x7FF) {
        out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp <= 0xFFFF) {
        out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else {
        out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
}

Text mapped(uint32_t cp) {
    if (cp >= 'A' && cp <= 'Z') cp += 'a' - 'A';
    if ((cp >= 0x00C0 && cp <= 0x00D6) || (cp >= 0x00D8 && cp <= 0x00DE)) cp += 0x20;
    if ((cp >= 0x0300 && cp <= 0x036F) || cp == 0xFE0E || cp == 0xFE0F ||
        (cp >= 0x1F3FB && cp <= 0x1F3FF) || cp == 0x200D) return {};

    // O bot usa letras small caps em avisos e legendas. Normalize essas
    // formas antes da busca para que a formatação não contorne as regras.
    switch (cp) {
        case 0x1D00: return "a"; // ᴀ
        case 0x0299: return "b"; // ʙ
        case 0x1D04: return "c"; // ᴄ
        case 0x1D05: return "d"; // ᴅ
        case 0x1D07: return "e"; // ᴇ
        case 0xA730: return "f"; // ꜰ
        case 0x0262: return "g"; // ɢ
        case 0x029C: return "h"; // ʜ
        case 0x026A: return "i"; // ɪ
        case 0x1D0A: return "j"; // ᴊ
        case 0x1D0B: return "k"; // ᴋ
        case 0x029F: return "l"; // ʟ
        case 0x1D0D: return "m"; // ᴍ
        case 0x0274: return "n"; // ɴ
        case 0x1D0F: return "o"; // ᴏ
        case 0x1D18: return "p"; // ᴘ
        case 0xA7AF: return "q"; // ꞯ
        case 0x0280: return "r"; // ʀ
        case 0xA731: return "s"; // ꜱ
        case 0x1D1B: return "t"; // ᴛ
        case 0x1D1C: return "u"; // ᴜ
        case 0x1D20: return "v"; // ᴠ
        case 0x1D21: return "w"; // ᴡ
        case 0x028F: return "y"; // ʏ
        case 0x1D22: return "z"; // ᴢ
        default: break;
    }

    if ((cp >= 0x00E0 && cp <= 0x00E5) || (cp >= 0x0101 && cp <= 0x0105) ||
        cp == 0x0101 || cp == 0x0103 || cp == 0x0105 || cp == 0x01CE || cp == 0x01DF ||
        cp == 0x01E1 || cp == 0x01FB || cp == 0x0201 || cp == 0x0203 || cp == 0x0227 ||
        cp == 0x1E01 || cp == 0x1E03 || cp == 0x1E05 || cp == 0x1E07 || cp == 0x1E09 ||
        cp == 0x1E0B || cp == 0x1E0D || cp == 0x1E0F || cp == 0x1E11 || cp == 0x1E13 ||
        cp == 0x1E15 || cp == 0x1E17 || cp == 0x1E19 || cp == 0x1E1B || cp == 0x1E1D ||
        cp == 0x1E1F || cp == 0x1E21 || cp == 0x1EA1 || cp == 0x1EA3 || cp == 0x1EA5 ||
        cp == 0x1EA7 || cp == 0x1EA9 || cp == 0x1EAB || cp == 0x1EAD || cp == 0x1EAF ||
        cp == 0x1EB1 || cp == 0x1EB3 || cp == 0x1EB5 || cp == 0x1EB7 || cp == 0x1EAF ||
        cp == 0x1D00 || cp == 0x1D43) return "a";
    if (cp == 0x00E7 || cp == 0x0107 || cp == 0x0109 || cp == 0x010B || cp == 0x010D ||
        cp == 0x0188 || cp == 0x023C || cp == 0x1E09 || cp == 0x1D04) return "c";
    if ((cp >= 0x00E8 && cp <= 0x00EB) || cp == 0x0113 || cp == 0x0115 || cp == 0x0117 ||
        cp == 0x0119 || cp == 0x011B || cp == 0x0205 || cp == 0x0207 || cp == 0x0229 ||
        (cp >= 0x1EB9 && cp <= 0x1EC7) || cp == 0x1D07 || cp == 0x1D49) return "e";
    if (cp == 0x0111 || cp == 0x010F || cp == 0x0256 || cp == 0x1E0D || cp == 0x1D05) return "d";
    if (cp == 0x00F0) return "d";
    if (cp == 0x00F1 || cp == 0x0144 || cp == 0x0146 || cp == 0x0148 || cp == 0x014B ||
        cp == 0x019E) return "n";
    if ((cp >= 0x00F2 && cp <= 0x00F6) || cp == 0x00F8 || cp == 0x014D || cp == 0x014F ||
        cp == 0x0151 || cp == 0x01A1 || cp == 0x01D2 || cp == 0x01EB || cp == 0x01ED ||
        (cp >= 0x1ECD && cp <= 0x1ED7) || cp == 0x1D0F || cp == 0x1D52) return "o";
    if (cp == 0x0153) return "oe";
    if (cp == 0x00DF || cp == 0x1E9E) return "ss";
    if (cp == 0x00E6) return "ae";
    if (cp == 0x00FE) return "th";
    if (cp == 0x0142) return "l";
    if ((cp >= 0x00F9 && cp <= 0x00FC) || cp == 0x0169 || cp == 0x016B || cp == 0x016D ||
        cp == 0x016F || cp == 0x0171 || cp == 0x0173 || cp == 0x01B0 || cp == 0x1EE5 ||
        cp == 0x1EE7 || cp == 0x1EE9 || cp == 0x1EEB || cp == 0x1EED || cp == 0x1EEF ||
        cp == 0x1EF1 || cp == 0x1D1C || cp == 0x1D64) return "u";
    if (cp == 0x00FD || cp == 0x00FF || cp == 0x0177 || cp == 0x1EF3 || cp == 0x1EF5 ||
        cp == 0x1EF7 || cp == 0x1EF9 || cp == 0x028F) return "y";
    if (cp == 0x015B || cp == 0x015D || cp == 0x015F || cp == 0x0161 || cp == 0x1E61 || cp == 0xA731) return "s";
    if (cp == 0xA730) return "f";
    if (cp == 0x0155 || cp == 0x0157 || cp == 0x0159 || cp == 0x027D || cp == 0x0280 || cp == 0x1D63) return "r";
    if (cp == 0x0125 || cp == 0x0127 || cp == 0x0266 || cp == 0x029C || cp == 0x1D0A) return "h";
    if (cp == 0x0129 || cp == 0x012B || cp == 0x012D || cp == 0x012F || cp == 0x0131 || cp == 0x026A || cp == 0x1D62) return "i";
    if (cp == 0x0135 || cp == 0x029D) return "j";
    if (cp == 0x0137 || cp == 0x0138) return "k";
    if (cp == 0x013A || cp == 0x013C || cp == 0x013E || cp == 0x0140 || cp == 0x0142 || cp == 0x029F) return "l";
    if (cp == 0x1D0D || cp == 0x0271) return "m";
    if (cp == 0x024B) return "q";

    Text out;
    encode(cp, out);
    return out;
}

bool whitespace(uint32_t cp) {
    return cp == 0x20 || (cp >= 0x09 && cp <= 0x0D) || cp == 0x00A0 ||
        (cp >= 0x2000 && cp <= 0x200A) || cp == 0x2028 || cp == 0x2029 ||
        cp == 0x202F || cp == 0x205F || cp == 0x3000;
}

bool punctuation(uint32_t cp) {
    if (cp < 0x80) return std::ispunct(static_cast<unsigned char>(cp)) != 0;
    return (cp >= 0x2000 && cp <= 0x206F) || (cp >= 0x2E00 && cp <= 0x2E7F) ||
        (cp >= 0x3001 && cp <= 0x303F) || (cp >= 0xFE10 && cp <= 0xFE1F) ||
        (cp >= 0xFE30 && cp <= 0xFE4F) || cp == 0x00A1 || cp == 0x00AB ||
        cp == 0x00BB || cp == 0x00BF || cp == 0x00B7;
}

bool emoji(uint32_t cp) {
    return (cp >= 0x1F000 && cp <= 0x1FAFF) || (cp >= 0x2600 && cp <= 0x27BF) ||
        (cp >= 0x2300 && cp <= 0x23FF);
}

std::vector<Token> tokens(const Text& input) {
    std::vector<uint32_t> cps;
    for (const auto cp : decode(input)) {
        const auto value = mapped(cp);
        const auto mappedCps = decode(value);
        cps.insert(cps.end(), mappedCps.begin(), mappedCps.end());
    }
    std::vector<Token> out;
    Text current;
    bool previousToken = false;
    bool gap = false;
    bool gapOnlySpace = true;
    auto flush = [&] {
        if (current.empty()) return;
        Text value = current == "vc" ? "voce" : current;
        out.push_back({std::move(value), !previousToken || (gap && gapOnlySpace)});
        current.clear();
        previousToken = true;
        gap = false;
        gapOnlySpace = true;
    };
    for (const auto cp : cps) {
        if (whitespace(cp) || punctuation(cp)) {
            flush();
            gap = true;
            if (!whitespace(cp)) gapOnlySpace = false;
            continue;
        }
        if (emoji(cp)) {
            flush();
            Text value;
            encode(cp, value);
            out.push_back({std::move(value), !previousToken || (gap && gapOnlySpace)});
            previousToken = true;
            gap = false;
            gapOnlySpace = true;
            continue;
        }
        encode(cp, current);
        gap = false;
        gapOnlySpace = true;
    }
    flush();
    return out;
}

bool vowel(uint32_t cp) { return cp == 'a' || cp == 'e' || cp == 'i' || cp == 'o' || cp == 'u'; }

bool tokenMatches(const Text& expected, const Text& actual) {
    const auto left = decode(expected), right = decode(actual);
    size_t i = 0, j = 0;
    while (i < left.size() && j < right.size()) {
        if (vowel(left[i])) {
            const auto ch = left[i];
            size_t needed = 0;
            while (i < left.size() && left[i] == ch) { ++needed; ++i; }
            if (j >= right.size() || right[j] != ch) return false;
            size_t actualRun = 0;
            while (j < right.size() && right[j] == ch) { ++actualRun; ++j; }
            if (actualRun < needed) return false;
        } else {
            if (left[i] != right[j]) return false;
            ++i;
            ++j;
        }
    }
    return i == left.size() && j == right.size();
}

std::vector<Text> entryTokens(const Text& value) {
    std::vector<Text> out;
    for (const auto& token : tokens(value)) out.push_back(token.value);
    return out;
}

Text joined(const std::vector<Text>& values) {
    Text out;
    for (const auto& value : values) {
        if (!out.empty()) out.push_back(' ');
        out += value;
    }
    return out;
}

std::vector<Text> splitWords(const Text& input) {
    return entryTokens(input);
}

std::vector<Text> splitPhrases(const Text& input) {
    std::vector<Text> result;
    Text current;
    for (const auto cp : decode(input)) {
        if (cp == ',' || cp == ';' || cp == '\n' || cp == '\r') {
            const auto value = trim(current);
            if (!value.empty()) result.push_back(value);
            current.clear();
        } else encode(cp, current);
    }
    const auto value = trim(current);
    if (!value.empty()) result.push_back(value);
    return result;
}

uint64_t readCount(const Json& value) {
    try {
        if (value.is_number_unsigned()) return value.get<uint64_t>();
        if (value.is_number_integer()) {
            const auto number = value.get<int64_t>();
            return number > 0 ? static_cast<uint64_t>(number) : 0;
        }
    } catch (...) {}
    return 0;
}

std::vector<Text> cleanIds(const std::vector<Text>& values) {
    std::vector<Text> ids;
    for (auto value : values) {
        value = trim(value);
        const auto device = value.find(':');
        const auto at = value.find('@');
        if (device != Text::npos && at != Text::npos && device < at) value.erase(device, at - device);
        if (value.ends_with("@lid") || value.ends_with("@s.whatsapp.net")) {
            if (std::find(ids.begin(), ids.end(), value) == ids.end()) ids.push_back(std::move(value));
        }
    }
    return ids;
}

std::vector<Text> idsFrom(const Json& record) {
    std::vector<Text> result;
    if (record.is_object() && record.contains("ids") && record["ids"].is_array()) {
        for (const auto& id : record["ids"]) if (id.is_string()) result.push_back(id.get<Text>());
    }
    return cleanIds(result);
}

bool overlaps(const std::set<Text>& left, const std::vector<Text>& right) {
    return std::any_of(right.begin(), right.end(), [&](const Text& id) { return left.contains(id); });
}

Json records(const Json& policy) {
    const auto found = policy.find("warningRecords");
    return found != policy.end() && found->is_array() ? *found : Json::array();
}

void ensureArray(Json& value) {
    if (!value.is_array()) value = Json::array();
}

} // namespace

bool contains(const Text& message, const Json& entries) {
    if (!entries.is_array()) return false;
    const auto haystack = tokens(message);
    if (haystack.empty()) return false;
    for (const auto& entry : entries) {
        if (!entry.is_string()) continue;
        const auto needle = tokens(entry.get<Text>());
        if (needle.empty() || needle.size() > haystack.size()) continue;
        for (size_t start = 0; start + needle.size() <= haystack.size(); ++start) {
            bool match = true;
            for (size_t offset = 0; offset < needle.size(); ++offset) {
                if (offset && !haystack[start + offset].separatedBySpace) { match = false; break; }
                if (!tokenMatches(needle[offset].value, haystack[start + offset].value)) { match = false; break; }
            }
            if (match) return true;
        }
    }
    return false;
}

std::vector<Text> addWords(Json& entries, const Text& input) {
    ensureArray(entries);
    std::set<Text> current;
    for (const auto& value : entries) if (value.is_string()) current.insert(joined(entryTokens(value.get<Text>())));
    std::vector<Text> changed;
    for (const auto& word : splitWords(input)) {
        if (word.empty() || !current.insert(word).second) continue;
        entries.push_back(word);
        changed.push_back(word);
    }
    return changed;
}

std::vector<Text> removeWords(Json& entries, const Text& input) {
    ensureArray(entries);
    const auto words = splitWords(input);
    const std::set<Text> requested(words.begin(), words.end());
    std::vector<Text> removed;
    Json next = Json::array();
    for (const auto& value : entries) {
        if (!value.is_string()) continue;
        const auto normalized = joined(entryTokens(value.get<Text>()));
        if (requested.contains(normalized)) removed.push_back(normalized);
        else next.push_back(value);
    }
    entries = std::move(next);
    return removed;
}

std::vector<Text> addPhrases(Json& entries, const Text& input) {
    ensureArray(entries);
    std::set<Text> current;
    for (const auto& value : entries) if (value.is_string()) current.insert(joined(entryTokens(value.get<Text>())));
    std::vector<Text> changed;
    for (const auto& phrase : splitPhrases(input)) {
        const auto normalizedTokens = entryTokens(phrase);
        if (normalizedTokens.size() < 2 || phrase.size() > 100)
            throw InputError("Cada frase precisa ter 2 ou mais palavras e até 100 caracteres.");
        const auto normalized = joined(normalizedTokens);
        if (!current.insert(normalized).second) continue;
        entries.push_back(normalized);
        changed.push_back(normalized);
    }
    return changed;
}

std::vector<Text> removePhrases(Json& entries, const Text& input) {
    ensureArray(entries);
    const auto phrases = splitPhrases(input);
    std::set<Text> requested;
    for (const auto& phrase : phrases) {
        const auto normalizedTokens = entryTokens(phrase);
        if (normalizedTokens.size() < 2 || phrase.size() > 100)
            throw InputError("Cada frase precisa ter 2 ou mais palavras e até 100 caracteres.");
        requested.insert(joined(normalizedTokens));
    }
    std::vector<Text> removed;
    Json next = Json::array();
    for (const auto& value : entries) {
        if (!value.is_string()) continue;
        const auto normalized = joined(entryTokens(value.get<Text>()));
        if (requested.contains(normalized)) removed.push_back(normalized);
        else next.push_back(value);
    }
    entries = std::move(next);
    return removed;
}

uint64_t limit(const Json& policy) {
    const auto found = policy.find("warningLimit");
    if (found == policy.end()) return 3;
    const auto value = readCount(*found);
    return value > 0 ? value : 3;
}

uint64_t count(const Json& policy, const std::vector<Text>& inputIds) {
    const auto ids = cleanIds(inputIds);
    if (ids.empty()) return 0;
    std::set<Text> merged(ids.begin(), ids.end());
    const auto list = records(policy);
    std::vector<bool> used(list.size());
    uint64_t total = 0;
    bool changed;
    do {
        changed = false;
        for (size_t i = 0; i < list.size(); ++i) {
            if (used[i]) continue;
            const auto recordIds = idsFrom(list[i]);
            if (!overlaps(merged, recordIds)) continue;
            used[i] = true;
            for (const auto& id : recordIds) merged.insert(id);
            total += readCount(list[i].value("quantity", Json{}));
            changed = true;
        }
    } while (changed);
    return total;
}

StrikeResult add(Json& policy, const std::vector<Text>& inputIds, const Text& messageId) {
    StrikeResult result;
    result.ids = cleanIds(inputIds);
    if (result.ids.empty()) return result;
    ensureArray(policy["warningSeen"]);
    if (!messageId.empty()) {
        for (const auto& item : policy["warningSeen"])
            if (item.is_string() && item.get<Text>() == messageId) {
                result.ok = result.duplicate = true;
                result.count = count(policy, result.ids);
                return result;
            }
        policy["warningSeen"].push_back(messageId);
        while (policy["warningSeen"].size() > 512) policy["warningSeen"].erase(policy["warningSeen"].begin());
    }

    auto list = records(policy);
    std::set<Text> merged(result.ids.begin(), result.ids.end());
    std::vector<bool> used(list.size());
    uint64_t previous = 0;
    bool changed;
    do {
        changed = false;
        for (size_t i = 0; i < list.size(); ++i) {
            if (used[i]) continue;
            const auto recordIds = idsFrom(list[i]);
            if (!overlaps(merged, recordIds)) continue;
            used[i] = true;
            for (const auto& id : recordIds) merged.insert(id);
            const auto quantity = readCount(list[i].value("quantity", Json{}));
            previous = quantity > std::numeric_limits<uint64_t>::max() - previous
                ? std::numeric_limits<uint64_t>::max() : previous + quantity;
            changed = true;
        }
    } while (changed);

    Json next = Json::array();
    for (size_t i = 0; i < list.size(); ++i) if (!used[i]) next.push_back(list[i]);
    result.count = previous == std::numeric_limits<uint64_t>::max() ? previous : previous + 1;
    result.ids.assign(merged.begin(), merged.end());
    next.push_back({{"ids",result.ids},{"quantity",result.count}});
    policy["warningRecords"] = std::move(next);
    result.ok = true;
    return result;
}

ReductionResult remove(Json& policy, const std::vector<Text>& inputIds, std::optional<uint64_t> amount) {
    ReductionResult result;
    const auto ids = cleanIds(inputIds);
    if (ids.empty()) return result;
    const auto list = records(policy);
    std::set<Text> merged(ids.begin(), ids.end());
    std::vector<bool> used(list.size());
    uint64_t previous = 0;
    bool changed;
    do {
        changed = false;
        for (size_t i = 0; i < list.size(); ++i) {
            if (used[i]) continue;
            const auto recordIds = idsFrom(list[i]);
            if (!overlaps(merged, recordIds)) continue;
            used[i] = true;
            for (const auto& id : recordIds) merged.insert(id);
            const auto quantity = readCount(list[i].value("quantity", Json{}));
            previous = quantity > std::numeric_limits<uint64_t>::max() - previous
                ? std::numeric_limits<uint64_t>::max() : previous + quantity;
            changed = true;
        }
    } while (changed);
    if (!previous) return result;
    result.removed = amount ? std::min(*amount, previous) : previous;
    result.remaining = previous - result.removed;
    Json next = Json::array();
    for (size_t i = 0; i < list.size(); ++i) if (!used[i]) next.push_back(list[i]);
    if (result.remaining) next.push_back({{"ids",std::vector<Text>(merged.begin(),merged.end())},
                                           {"quantity",result.remaining}});
    policy["warningRecords"] = std::move(next);
    result.ok = true;
    return result;
}

} // namespace warnings
