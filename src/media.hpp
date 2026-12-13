#pragma once
#include "common.hpp"
#include "transport.hpp"

class Media {
    const Config& cfg;
    Transport& wa;
public:
    Media(const Config& config, Transport& transport) : cfg(config), wa(transport) {}
    void source(const Json& message, const fs::path& input, const fs::path& audio);
    void imageFromSticker(const Json& message, const Text& replyId);
    void squareSticker(const Json& source, const Text& replyId);
    void stickerFrom(const Json& source, const Text& replyId, const Json& crop = nullptr);
    void sticker(const Text& chat, const Text& replyId, const Text& kind,
                 const fs::path& input, const fs::path& sourceAudio,
                 const fs::path& dir, const Json& crop = nullptr);
};
