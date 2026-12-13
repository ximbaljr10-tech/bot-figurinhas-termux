#include <webp/encode.h>
#include <webp/mux.h>

#include <algorithm>
#include <charconv>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <future>
#include <memory>
#include <sched.h>
#include <thread>
#include <string>
#include <string_view>
#include <vector>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>

namespace {
constexpr int kOverBudget = 2;
constexpr int kMaxFrames = 600;

struct Bytes {
    WebPData value{};
    ~Bytes() { WebPDataClear(&value); }
};

struct FrameBuffer {
    FrameBuffer() { WebPMemoryWriterInit(&value); }
    ~FrameBuffer() { WebPMemoryWriterClear(&value); }
    WebPMemoryWriter value{};
};

int parseInt(const char* raw, int min, int max) {
    const std::string_view text(raw);
    int number = 0;
    const auto end = text.data() + text.size();
    const auto [last, error] = std::from_chars(text.data(), end, number);
    return error == std::errc{} && last == end && number >= min && number <= max
        ? number : -1;
}

bool runFfmpeg(std::vector<std::string> arguments) {
    std::vector<char*> argv;
    for (auto& argument : arguments) argv.push_back(argument.data());
    argv.push_back(nullptr);
    const auto parent = getpid();
    const auto child = fork();
    if (child < 0) return false;
    if (child == 0) {
        if (prctl(PR_SET_PDEATHSIG, SIGKILL) < 0 || getppid() != parent) _exit(1);
        execvp(argv[0], argv.data());
        _exit(127);
    }
    int status;
    pid_t waited;
    do { waited = waitpid(child, &status, 0); } while (waited < 0 && errno == EINTR);
    return waited == child && WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

bool validOpus(const char* path) {
    const std::unique_ptr<FILE, decltype(&std::fclose)> file(std::fopen(path, "rb"), std::fclose);
    if (!file) return false;
    uint8_t header[27];
    uint8_t segments[255], body[255 * 255];
    std::uint64_t preskip = 0;
    for (int page = 0; page < 150; ++page) {
        if (std::fread(header, 1, sizeof(header), file.get()) != sizeof(header) ||
            std::memcmp(header, "OggS", 4) != 0 || header[4] != 0) return false;
        const auto count = header[26];
        if (std::fread(segments, 1, count, file.get()) != count) return false;
        std::size_t length = 0;
        for (int i = 0; i < count; ++i) length += segments[i];
        if (std::fread(body, 1, length, file.get()) != length) return false;
        if (page == 0) {
            if (length < 19 || std::memcmp(body, "OpusHead", 8) != 0 || body[9] != 1) return false;
            preskip = body[10] | (std::uint64_t(body[11]) << 8);
        }
        if (header[5] & 4) {
            std::uint64_t samples = 0;
            for (int i = 0; i < 8; ++i) samples |= std::uint64_t(header[6 + i]) << (8 * i);
            return page >= 2 && samples > preskip && samples != UINT64_MAX;
        }
    }
    return false;
}

bool convertAudio(const char* input, const char* output, const std::string& duration,
                  bool mp3Input, bool mp3Output) {
    std::vector<std::string> args{
        "ffmpeg", "-nostdin", "-v", "error", "-y", "-threads", "1",
        "-protocol_whitelist", "file,pipe", "-format_whitelist",
        mp3Input ? "mp3" : "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm",
        "-i", input, "-map", "0:a:0", "-vn", "-t", duration,
        "-af", "highpass=f=80,aresample=48000,asetpts=N/SR/TB", "-map_metadata", "-1",
        "-ar", "48000", "-ac", "1", "-c:a", mp3Output ? "libmp3lame" : "libopus",
        "-b:a", mp3Output ? "160k" : "24k", "-f", mp3Output ? "mp3" : "ogg", output,
    };
    return runFfmpeg(std::move(args));
}

int prepareAudio(const char* input, const char* intermediate, const char* output,
                 int milliseconds, bool preferMp3) {
    const auto duration = std::to_string(milliseconds / 1000.0);
    if (!preferMp3 && convertAudio(input, output, duration, false, false) && validOpus(output)) {
        std::puts("opus");
        return 0;
    }
    if (!convertAudio(input, intermediate, duration, false, true) ||
        !convertAudio(intermediate, output, duration, true, false) || !validOpus(output)) return 1;
    std::puts("mp3");
    return 0;
}

unsigned renderWorkers() {
    cpu_set_t allowed;
    CPU_ZERO(&allowed);
    if (sched_getaffinity(0, sizeof(allowed), &allowed) == 0) {
        const auto count = CPU_COUNT(&allowed);
        if (count > 0) return static_cast<unsigned>(count);
    }
    return std::max(1u, std::thread::hardware_concurrency());
}

std::unique_ptr<FrameBuffer> encodeFrame(const WebPConfig& config, int size,
                                         std::vector<uint8_t> pixels) {
    WebPPicture picture;
    if (!WebPPictureInit(&picture)) return nullptr;
    const auto area = static_cast<std::size_t>(size) * size;
    const auto chroma = area / 4;
    picture.width = picture.height = size;
    picture.colorspace = WEBP_YUV420A;
    picture.y = pixels.data();
    picture.u = picture.y + area;
    picture.v = picture.u + chroma;
    picture.a = picture.v + chroma;
    picture.y_stride = picture.a_stride = size;
    picture.uv_stride = size / 2;
    picture.writer = WebPMemoryWrite;

    auto encoded = std::make_unique<FrameBuffer>();
    picture.custom_ptr = &encoded->value;
    if (!WebPEncode(&config, &picture)) return nullptr;
    return encoded;
}

int render(int size, int quality, int rate, std::size_t budget, int effort) {
    WebPConfig config;
    if (!WebPConfigPreset(&config, WEBP_PRESET_DEFAULT, static_cast<float>(quality))) return 1;
    config.method = effort;

    const std::unique_ptr<WebPMux, decltype(&WebPMuxDelete)> mux(WebPMuxNew(), WebPMuxDelete);
    // Keep each frame full-size and independent for WhatsApp clients.
    const WebPMuxAnimParams animation{0, 0};
    if (!mux || WebPMuxSetAnimationParams(mux.get(), &animation) != WEBP_MUX_OK ||
        WebPMuxSetCanvasSize(mux.get(), size, size) != WEBP_MUX_OK) return 1;

    const auto area = static_cast<std::size_t>(size) * size;
    const auto pixelBytes = area * 2 + (area / 4) * 2;
    const auto workers = renderWorkers();
    std::deque<std::future<std::unique_ptr<FrameBuffer>>> pending;
    int submitted = 0;
    int frames = 0;
    std::size_t bytes = 64;
    const auto writeNext = [&]() {
        auto encoded = pending.front().get();
        pending.pop_front();
        if (!encoded) return 1;
        bytes += encoded->value.size + 24;
        if (bytes > budget) return kOverBudget;

        WebPMuxFrameInfo frame{};
        frame.id = WEBP_CHUNK_ANMF;
        frame.dispose_method = WEBP_MUX_DISPOSE_NONE;
        frame.blend_method = WEBP_MUX_NO_BLEND;
        frame.bitstream = {encoded->value.mem, encoded->value.size};
        frame.duration = static_cast<int>(std::lround((frames + 1) * 1000000.0 / rate) -
                                          std::lround(frames * 1000000.0 / rate));
        if (WebPMuxPushFrame(mux.get(), &frame, 1) != WEBP_MUX_OK) return 1;
        ++frames;
        return 0;
    };

    for (;;) {
        std::vector<uint8_t> pixels(pixelBytes);
        const auto count = std::fread(pixels.data(), 1, pixels.size(), stdin);
        if (count == 0 && std::feof(stdin)) break;
        if (count != pixels.size() || submitted == kMaxFrames) return 1;
        pending.push_back(std::async(workers == 1 ? std::launch::deferred : std::launch::async,
                                     encodeFrame, std::cref(config), size, std::move(pixels)));
        ++submitted;
        if (pending.size() >= workers) {
            if (const auto status = writeNext(); status) return status;
        }
    }
    while (!pending.empty()) {
        if (const auto status = writeNext(); status) return status;
    }

    Bytes output;
    if (frames == 0 || WebPMuxAssemble(mux.get(), &output.value) != WEBP_MUX_OK) return 1;
    if (output.value.size > budget) return kOverBudget;
    if (std::fwrite(output.value.bytes, 1, output.value.size, stdout) != output.value.size ||
        std::fflush(stdout) != 0) return 1;
    std::fprintf(stderr, "%d\n", frames);
    return 0;
}

struct SamplePicture {
    WebPPicture value{};
    SamplePicture() { WebPPictureInit(&value); value.use_argb = 1; }
    ~SamplePicture() { WebPPictureFree(&value); }
    SamplePicture(const SamplePicture&) = delete;
    SamplePicture& operator=(const SamplePicture&) = delete;
};

std::size_t encodeSampleSize(const WebPConfig& config, const WebPPicture* src) {
    SamplePicture dst;
    if (!WebPPictureCopy(src, &dst.value)) return 0;
    FrameBuffer encoded;
    dst.value.writer = WebPMemoryWrite;
    dst.value.custom_ptr = &encoded.value;
    if (!WebPEncode(&config, &dst.value)) return 0;
    return encoded.value.size;
}

int plan(int totalFrames, std::size_t budget, int effort) {
    constexpr int kBase = 512;
    constexpr std::size_t kFrameBytes = std::size_t(kBase) * kBase * 4;
    std::vector<std::unique_ptr<SamplePicture>> samples;
    std::vector<uint8_t> rgba(kFrameBytes);
    while (samples.size() < 8) {
        std::size_t got = 0;
        while (got < kFrameBytes) {
            const auto n = std::fread(rgba.data() + got, 1, kFrameBytes - got, stdin);
            if (n == 0) break;
            got += n;
        }
        if (got != kFrameBytes) break;
        auto pic = std::make_unique<SamplePicture>();
        pic->value.width = kBase;
        pic->value.height = kBase;
        if (!WebPPictureImportRGBA(&pic->value, rgba.data(), kBase * 4)) return 1;
        samples.push_back(std::move(pic));
    }
    if (samples.empty()) return 1;

    const auto workers = std::min<unsigned>(renderWorkers(), static_cast<unsigned>(samples.size()));
    struct Tier { int side; int minQ; int maxQ; };
    constexpr Tier tiers[] = {
        {512, 62, 92}, {448, 58, 90}, {384, 54, 88}, {320, 50, 86},
        {288, 46, 84}, {256, 42, 82}, {224, 38, 80}, {192, 34, 78},
        {160, 28, 75}, {128, 22, 72},
    };
    const double target = static_cast<double>(budget) * 0.92;

    for (const auto& tier : tiers) {
        std::vector<std::unique_ptr<SamplePicture>> scaled;
        scaled.reserve(samples.size());
        for (const auto& s : samples) {
            auto p = std::make_unique<SamplePicture>();
            if (!WebPPictureCopy(&s->value, &p->value)) return 1;
            if (tier.side != kBase && !WebPPictureRescale(&p->value, tier.side, tier.side)) return 1;
            scaled.push_back(std::move(p));
        }

        auto estimate = [&](int quality) -> double {
            WebPConfig cfg;
            if (!WebPConfigPreset(&cfg, WEBP_PRESET_DEFAULT, static_cast<float>(quality))) return 1e18;
            cfg.method = effort;
            std::vector<std::future<std::size_t>> jobs;
            jobs.reserve(scaled.size());
            for (const auto& p : scaled) {
                jobs.push_back(std::async(workers > 1 ? std::launch::async : std::launch::deferred,
                                          encodeSampleSize, std::cref(cfg), &p->value));
            }
            std::size_t total = 0;
            for (auto& j : jobs) {
                const auto sz = j.get();
                if (!sz) return 1e18;
                total += sz + 24;
            }
            return (static_cast<double>(total) / static_cast<double>(scaled.size())) *
                   static_cast<double>(totalFrames) + 64.0;
        };

        if (estimate(tier.minQ) > target) continue;
        int lo = tier.minQ, hi = tier.maxQ, best = tier.minQ;
        while (hi - lo > 2) {
            const int mid = (lo + hi) / 2;
            if (estimate(mid) <= target) {
                best = mid;
                lo = mid;
            } else {
                hi = mid;
            }
        }
        std::printf("%d %d\n", tier.side, best);
        return 0;
    }
    std::printf("128 18\n");
    return 0;
}
}

int main(int argc, char** argv) {
    if (argc == 5 && std::string_view(argv[1]) == "plan") {
        const int totalFrames = parseInt(argv[2], 1, kMaxFrames);
        const int budget = parseInt(argv[3], 128, 999000);
        const int effort = parseInt(argv[4], 0, 6);
        if (totalFrames < 0 || budget < 0 || effort < 0) return 1;
        return plan(totalFrames, static_cast<std::size_t>(budget), effort);
    }
    if (argc == 7 && std::string_view(argv[1]) == "audio") {
        const int milliseconds = parseInt(argv[5], 1, 120000);
        const auto mode = std::string_view(argv[6]);
        if (milliseconds < 0 || (mode != "mp3" && mode != "auto")) return 1;
        return prepareAudio(argv[2], argv[3], argv[4], milliseconds, mode == "mp3");
    }
    if (argc != 6) return 1;
    const int size = parseInt(argv[1], 96, 512);
    const int quality = parseInt(argv[2], 0, 100);
    const int rate = parseInt(argv[3], 1000, 60000);
    const int budget = parseInt(argv[4], 128, 999000);
    const int effort = parseInt(argv[5], 0, 6);
    if (size < 0 || size % 2 || quality < 0 || rate < 0 || budget < 0 || effort < 0) return 1;
    return render(size, quality, rate, static_cast<std::size_t>(budget), effort);
}
