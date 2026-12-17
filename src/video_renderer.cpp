#include "video_renderer.hpp"
#include "sticker_texts.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <csignal>
#include <cstdio>
#include <fcntl.h>
#include <iostream>
#include <spawn.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

extern char** environ;
namespace {
const Text allowedFormats = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm";
struct Preset { int side; int quality; };
constexpr std::array presets{Preset{512,60},Preset{400,45},Preset{320,38},Preset{256,28},
                             Preset{256,22},Preset{192,45},Preset{192,18},Preset{160,18},
                             Preset{128,16},Preset{96,14}};

double number(const Json& value, const Text& field) {
    try {
        const auto text = value.at(field).get<Text>();
        const auto n = std::stod(text);
        if (std::isfinite(n) && n > 0) return n;
    } catch (const std::exception&) {}
    return 0;
}

pid_t start(const std::vector<Text>& args, int input, int output) {
    struct Actions {
        posix_spawn_file_actions_t value{};
        Actions() {
            if (posix_spawn_file_actions_init(&value)) throw std::runtime_error("spawn init");
        }
        ~Actions() { posix_spawn_file_actions_destroy(&value); }
    } actions;
    if ((input < 0 ? posix_spawn_file_actions_addopen(&actions.value,STDIN_FILENO,"/dev/null",O_RDONLY,0)
                   : posix_spawn_file_actions_adddup2(&actions.value,input,STDIN_FILENO)) ||
        posix_spawn_file_actions_adddup2(&actions.value,output,STDOUT_FILENO) ||
        posix_spawn_file_actions_addopen(&actions.value,STDERR_FILENO,"/dev/null",O_WRONLY,0))
        throw std::runtime_error("spawn pipes");

    std::vector<char*> argv;
    for (const auto& arg : args) argv.push_back(const_cast<char*>(arg.c_str()));
    argv.push_back(nullptr);
    pid_t pid{};
    if (posix_spawnp(&pid,argv.front(),&actions.value,nullptr,argv.data(),environ))
        throw std::runtime_error(args.front() + " indisponível");
    return pid;
}

void terminate(pid_t pid) {
    if (pid <= 0) return;
    kill(pid,SIGKILL);
    while (waitpid(pid,nullptr,0) < 0 && errno == EINTR) {}
}
int exitCode(int status) { return WIFEXITED(status) ? WEXITSTATUS(status) : -1; }

bool encode(const Config& cfg, const fs::path& input, const fs::path& output,
            double duration, size_t budget, Preset preset, const Text& crop) {
    const auto side = std::to_string(preset.side);
    const auto begin = std::chrono::steady_clock::now();
    // O mesmo renderizador roda em servidores e em celulares. No Termux, 18 s
    // não bastam para decodificar e comprimir um vídeo longo sem perder quadros.
    const auto deadline = std::clamp(std::chrono::seconds(std::lround(duration * 3)), 24s, 90s);
    const auto filter = "fps=15," + (crop.empty() ? Text{} : crop + ",") +
        "scale=" + side + ":" + side + ":force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos," +
        "format=yuva420p,pad=" + side + ":" + side + ":(ow-iw)/2:(oh-ih)/2:color=black@0";
    int endpoints[2];
    if (pipe2(endpoints,O_CLOEXEC)) throw std::runtime_error("pipe do render");
    const int file = open(output.c_str(),O_WRONLY | O_CLOEXEC | O_CREAT | O_TRUNC,0600);
    if (file < 0) {
        close(endpoints[0]); close(endpoints[1]);
        throw std::runtime_error("arquivo de saída");
    }
    pid_t decoder{}, encoder{};
    try {
        encoder = start({cfg.videoRenderer.string(),side,std::to_string(preset.quality),"15000",
                         std::to_string(budget),"2"},endpoints[0],file);
        decoder = start({"ffmpeg","-nostdin","-v","error","-threads","0","-filter_threads","0",
            "-protocol_whitelist","file,pipe","-format_whitelist",allowedFormats,"-i",input.string(),
            "-map","0:v:0","-an","-t",std::to_string(duration),"-vf",filter,
            "-threads","1","-f","rawvideo","pipe:1"},-1,endpoints[1]);
    } catch (...) {
        close(endpoints[0]); close(endpoints[1]); close(file);
        terminate(encoder);
        throw;
    }
    close(endpoints[0]); close(endpoints[1]); close(file);
    int decoded{}, encoded{};
    auto collect = [](pid_t& pid, int& status) {
        if (pid <= 0) return;
        auto found = waitpid(pid,&status,WNOHANG);
        if (found == pid) pid = 0;
    };
    while (encoder || decoder) {
        collect(encoder,encoded);
        collect(decoder,decoded);
        if (!encoder && exitCode(encoded) != 0 && decoder) {
            terminate(decoder);
            decoder = 0;
        }
        if (!encoder && !decoder) break;
        if (std::chrono::steady_clock::now() - begin > deadline) {
            terminate(encoder); terminate(decoder);
            throw std::runtime_error("tempo limite da conversão WebP após " +
                                     std::to_string(deadline.count()) + " s");
        }
        std::this_thread::sleep_for(4ms);
    }
    if (exitCode(encoded) == 2) return false;
    if (exitCode(encoded) || exitCode(decoded) || !fs::file_size(output))
        throw std::runtime_error("falha na conversão nativa WebP (decodificador " +
                                 std::to_string(exitCode(decoded)) + ", codificador " +
                                 std::to_string(exitCode(encoded)) + ")");
    const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now()-begin).count();
    std::clog << "[STICKER_CPP] WebP " << preset.side << " px, q=" << preset.quality << ", 15 fps, " << fs::file_size(output)
              << " bytes em " << elapsed << " ms\n";
    return true;
}
}

VideoInfo probeVideo(const fs::path& input, const fs::path& probe) {
    runProcess({"ffprobe","-v","error","-protocol_whitelist","file,pipe","-format_whitelist",allowedFormats,
        "-analyzeduration","12000000","-probesize","20000000",
        "-show_entries","stream=codec_type,codec_name,profile,duration:format=duration:format_tags=major_brand",
        "-of","json",input.string()},8s,probe);
    const auto facts = Json::parse(fileBytes(probe,64 * 1024));
    const auto format = facts.value("format",Json::object());
    double videoDuration{};
    bool hasVideo{}, audio{}, special{};
    for (const auto& stream : facts.at("streams")) {
        const auto type = stream.value("codec_type",Text{});
        if (type == "video" && !hasVideo) {
            hasVideo = true;
            videoDuration = number(stream,"duration");
        } else if (type == "audio" && !audio) {
            audio = true;
            const auto codec = stream.value("codec_name",Text{});
            special = (codec == "aac" && lower(stream.value("profile",Text{})).starts_with("he-aac")) ||
                (codec != "aac" && codec != "opus" && codec != "mp3" && !codec.starts_with("pcm_"));
        }
    }
    const auto duration = videoDuration > 0 ? videoDuration : number(format,"duration");
    if (!hasVideo || duration <= 0) throw std::runtime_error("duração do vídeo indisponível");
    if (duration > stickerText::acceptedVideoSeconds) throw InputError(stickerText::tooLong(duration));
    const auto brand = format.value("tags",Json::object()).value("major_brand",Text{});
    return {std::min(duration,double(stickerText::maxVideoSeconds)),audio,special || lower(trim(brand)) == "qt"};
}

Preset planPreset(const Config& cfg, const fs::path& input, double duration, size_t budget, const Text& crop) {
    const int totalFrames = std::clamp(int(std::ceil(duration * 15.0)), 1, 600);
    int inPipe[2], outPipe[2];
    if (pipe2(inPipe, O_CLOEXEC)) return {0, 0};
    if (pipe2(outPipe, O_CLOEXEC)) {
        close(inPipe[0]); close(inPipe[1]);
        return {0, 0};
    }
    pid_t planner{};
    try {
        planner = start({cfg.videoRenderer.string(), "plan", std::to_string(totalFrames),
                         std::to_string(budget), "2"}, inPipe[0], outPipe[1]);
    } catch (...) {
        close(inPipe[0]); close(inPipe[1]); close(outPipe[0]); close(outPipe[1]);
        return {0, 0};
    }
    close(inPipe[0]);
    close(outPipe[1]);

    const Text sampleFilter = (crop.empty() ? Text{} : crop + ",") +
        "scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,"
        "format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0";
    constexpr std::array<double, 5> marks{0.08, 0.28, 0.48, 0.68, 0.86};
    for (double mark : marks) {
        const double ts = std::max(0.0, duration * mark);
        try {
            pid_t ff = start({"ffmpeg", "-nostdin", "-v", "error", "-threads", "2",
                "-protocol_whitelist", "file,pipe", "-format_whitelist", allowedFormats,
                "-ss", std::to_string(ts), "-i", input.string(),
                "-map", "0:v:0", "-an", "-frames:v", "1", "-vf", sampleFilter,
                "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"}, -1, inPipe[1]);
            const auto t0 = std::chrono::steady_clock::now();
            int st = 0;
            while (waitpid(ff, &st, WNOHANG) == 0) {
                if (std::chrono::steady_clock::now() - t0 > 3s) { terminate(ff); break; }
                std::this_thread::sleep_for(2ms);
            }
        } catch (...) {}
    }
    close(inPipe[1]);

    Text reply;
    char buf[64];
    ssize_t n = 0;
    while ((n = read(outPipe[0], buf, sizeof(buf))) > 0) reply.append(buf, static_cast<size_t>(n));
    close(outPipe[0]);

    int status = 0;
    const auto t0 = std::chrono::steady_clock::now();
    while (waitpid(planner, &status, WNOHANG) == 0) {
        if (std::chrono::steady_clock::now() - t0 > 6s) { terminate(planner); return {0, 0}; }
        std::this_thread::sleep_for(3ms);
    }
    if (exitCode(status) != 0) return {0, 0};
    int side = 0, quality = 0;
    if (std::sscanf(reply.c_str(), "%d %d", &side, &quality) == 2 &&
        side >= 96 && side <= 512 && quality >= 10 && quality <= 100)
        return {side, quality};
    return {0, 0};
}

void renderVideoSticker(const Config& cfg, const fs::path& input, const fs::path& output,
                        double duration, size_t budget, const Text& crop) {
    const auto planned = planPreset(cfg, input, duration, budget, crop);
    if (planned.side > 0) {
        if (encode(cfg, input, output, duration, budget, planned, crop)) return;
        if (planned.quality >= 42 &&
            encode(cfg, input, output, duration, budget, {planned.side, std::max(26, planned.quality - 14)}, crop))
            return;
        for (const auto& preset : presets) {
            if (preset.side < planned.side && encode(cfg, input, output, duration, budget, preset, crop))
                return;
        }
    } else {
        const auto offset = duration >= 8 ? 2u : duration >= 6 ? 1u : 0u;
        for (size_t i = offset; i < presets.size(); ++i)
            if (encode(cfg, input, output, duration, budget, presets[i], crop)) return;
    }
    throw stickerText::SizeError("A figurinha não coube no limite de 999 KB.");
}
