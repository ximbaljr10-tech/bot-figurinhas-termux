#pragma once
#include "common.hpp"

struct VideoInfo {
    double duration;
    bool audio;
    bool preferMp3;
};
VideoInfo probeVideo(const fs::path& input, const fs::path& probe);
void renderVideoSticker(const Config& cfg, const fs::path& input, const fs::path& output,
                        double duration, size_t budget, const Text& crop);
