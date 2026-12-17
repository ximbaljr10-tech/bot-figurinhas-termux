#include "media.hpp"
#include "video_renderer.hpp"
#include "sticker_texts.hpp"
#include "sticker_brand.hpp"
#include <algorithm>
#include <cmath>
#include <fstream>
#include <future>
#include <iostream>
#include <syncstream>
#include <memory>

namespace {
constexpr size_t stickerLimit = 999000;
constexpr size_t sourceLimit = 32 * 1024 * 1024;
}

void Media::source(const Json& message, const fs::path& input, const fs::path& audio) {
    wa.request({{"op","download"},{"chat",message.at("chat")},{"id",message.at("id")},
                {"path",input.string()},{"audio",audio.string()}},90s);
    if (fs::file_size(input) > sourceLimit) throw InputError("Essa mídia é grande demais.");
}

void Media::imageFromSticker(const Json& message, const Text& replyId) {
    Temp tmp(cfg.state);
    const auto input = tmp.dir / "source.webp";
    const auto frame = tmp.dir / "frame.webp";
    const auto output = tmp.dir / "foto.png";
    wa.request({{"op","download"},{"chat",message.at("chat")},{"id",message.at("id")},
                {"path",input.string()},{"visualOnly",true}});
    runProcess({cfg.renderer.string(),"frame",input.string(),frame.string()},8s);
    runProcess({"ffmpeg","-nostdin","-v","error","-protocol_whitelist","file,pipe","-i",frame.string(),
                "-frames:v","1",output.string()},10s);
    wa.request({{"op","send_file"},{"chat",message.at("chat")},{"id",replyId},
                {"kind","image"},{"mime","image/png"},{"path",output.string()}},45s);
}

void Media::squareSticker(const Json& message, const Text& replyId) {
    Temp tmp(cfg.state);
    const auto source = tmp.dir / "source.webp";
    const auto output = tmp.dir / "square.webp";
    const auto started = std::chrono::steady_clock::now();
    const auto metadata = wa.request({{"op","download_square_sticker"},{"chat",message.at("chat")},
        {"sourceId",message.at("id")},{"path",source.string()}},30s);
    const auto downloaded = std::chrono::steady_clock::now();
    constexpr size_t metadataReserve = 1024;
    const auto audioBytes = metadata.at("audioBytes").get<size_t>();
    if (audioBytes >= stickerLimit - metadataReserve - 1024)
        throw InputError("O áudio original não deixa espaço suficiente para a figurinha.");
    try {
        runProcess({cfg.renderer.string(),"stretch",source.string(),output.string(),
            "0.5","0.5","1","0","120000",std::to_string(stickerLimit-audioBytes-metadataReserve)},14s);
        setStickerBrand(output,stickerLimit-audioBytes);
    } catch (const ProcessError& error) {
        if (error.code == 2) throw InputError("A figurinha quadrada com o áudio ultrapassou 999 KB.");
        throw;
    }
    const auto rendered = std::chrono::steady_clock::now();
    wa.request({{"op","send_square_sticker"},{"chat",message.at("chat")},{"id",replyId},
        {"sourceId",message.at("id")},{"path",output.string()}},30s);
    const auto sent = std::chrono::steady_clock::now();
    const auto ms = [](auto elapsed) { return std::chrono::duration_cast<std::chrono::milliseconds>(elapsed).count(); };
    std::osyncstream(std::clog) << "[AMASSAR] download=" << ms(downloaded-started)
        << "ms conversão=" << ms(rendered-downloaded) << "ms envio=" << ms(sent-rendered)
        << "ms total=" << ms(sent-started) << "ms\n";
}

void Media::stickerFrom(const Json& event, const Text& replyId, const Json& crop) {
    Temp tmp(cfg.state);
    const auto input = tmp.dir / "source";
    const auto audio = tmp.dir / "source.ogg";
    const auto start = std::chrono::steady_clock::now();
    source(event,input,audio);
    const auto downloaded = std::chrono::steady_clock::now();
    sticker(event.at("chat"),replyId,event.at("kind"),input,audio,tmp.dir,crop);
    const auto finish = std::chrono::steady_clock::now();
    auto millis = [](auto elapsed) { return std::chrono::duration_cast<std::chrono::milliseconds>(elapsed).count(); };
    std::osyncstream(std::clog) << "[STICKER_CPP_TIMING] download=" << millis(downloaded-start)
              << "ms total=" << millis(finish-start) << "ms\n";
}

void Media::sticker(const Text& chat, const Text& replyId, const Text& kind,
                    const fs::path& input, const fs::path& sourceAudio,
                    const fs::path& dir, const Json& crop) {
    const auto output = dir / ("result-" + token() + ".webp");
    auto audio = dir / ("sound-" + token() + ".ogg");
    const auto probe = dir / ("probe-" + token() + ".json");
    double seconds = 0;
    constexpr size_t reserved = 12'288;
    auto budget = stickerLimit - reserved;

    const bool selection = crop.is_object();
    Text filter;
    if (selection) {
        const auto x = crop.at("x").get<double>();
        const auto y = crop.at("y").get<double>();
        const auto zoom = crop.at("zoom").get<double>();
        const auto side = "max(2,floor(min(iw,ih)*" + std::to_string(zoom) + "/2)*2)";
        filter = "crop='" + side + "':'" + side + "':'(iw-ow)*" + std::to_string(x) +
                 "':'(ih-oh)*" + std::to_string(y) + "'";
    }

    if (kind == "video") {
        const auto info = probeVideo(input,probe);
        if (info.audio) {
            runProcess({cfg.videoRenderer.string(),"audio",input.string(),
                (dir / (audio.stem().string() + ".mp3")).string(),audio.string(),
                std::to_string(std::max(1L,std::lround(info.duration * 1000))),
                info.preferMp3 ? "mp3" : "auto"},
                std::clamp(std::chrono::seconds(std::lround(info.duration * 2)),20s,70s));
            const auto bytes = fs::file_size(audio);
            if (!bytes || bytes >= budget) throw InputError("O áudio ultrapassa o limite da figurinha.");
            budget -= bytes;
            runProcess({"ffprobe","-v","error","-protocol_whitelist","file,pipe","-f","ogg",
                "-show_entries","format=duration","-of","json",audio.string()},8s,probe);
            const auto stats = Json::parse(fileBytes(probe,64 * 1024));
            const double actualSeconds = std::stod(stats.at("format").at("duration").get<Text>());
            if (!(actualSeconds > 0) || !std::isfinite(actualSeconds)) throw std::runtime_error("áudio convertido inválido");
            seconds = std::min(actualSeconds,info.duration);
        }
        renderVideoSticker(cfg,input,output,info.duration,budget,filter);
    } else {
        if (fs::exists(sourceAudio)) {
            runProcess({"ffprobe","-v","error","-protocol_whitelist","file,pipe","-f","ogg",
                "-show_entries","stream=codec_name:format=duration","-of","json",sourceAudio.string()},8s,probe);
            const auto stats = Json::parse(fileBytes(probe,64 * 1024));
            const auto codec = stats.at("streams").at(0).value("codec_name",Text{});
            const double duration = std::stod(stats.at("format").at("duration").get<Text>());
            if (!(duration > 0) || !std::isfinite(duration)) throw std::runtime_error("áudio original inválido");
            constexpr double maxDuration = stickerText::maxVideoSeconds;
            seconds = std::min(duration,maxDuration);
            if (codec == "opus" && duration <= maxDuration) audio = sourceAudio;
            else runProcess({"ffmpeg","-nostdin","-v","error","-protocol_whitelist","file,pipe","-f","ogg",
                "-i",sourceAudio.string(),"-map","0:a:0","-vn","-t",std::to_string(maxDuration),"-c:a","libopus",
                "-af","highpass=f=80","-b:a","24k","-ar","48000","-ac","1","-f","ogg",audio.string()},16s);
            const auto bytes = fs::file_size(audio);
            if (!bytes || bytes >= budget) throw InputError("O áudio ultrapassa o limite da figurinha.");
            budget -= bytes;
        }
        if (kind == "sticker") {
            runProcess({cfg.renderer.string(),selection ? "crop" : "center",input.string(),output.string(),
                selection ? std::to_string(crop.at("x").get<double>()) : "0.5",
                selection ? std::to_string(crop.at("y").get<double>()) : "0.5",
                selection ? std::to_string(crop.at("zoom").get<double>()) : "1.0",
                "0",std::to_string(stickerText::maxVideoSeconds * 1000),std::to_string(budget)},20s);
        } else {
            const Text fit = (filter.empty() ? Text{} : filter + ",") +
                "scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,"
                "format=bgra,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0";
            for (int quality : {95,86,76,65,52}) {
                runProcess({"ffmpeg","-y","-nostdin","-v","error","-protocol_whitelist","file,pipe",
                    "-threads","1","-filter_threads","1","-i",input.string(),"-an","-vf",fit,
                    "-c:v","libwebp","-quality",std::to_string(quality),"-frames:v","1",output.string()},20s);
                if (fs::file_size(output) <= budget) break;
            }
        }
    }

    const auto outputBytes = fs::file_size(output);
    const auto audioBytes = seconds > 0 ? fs::file_size(audio) : 0;
    if (!outputBytes || outputBytes > budget || outputBytes + audioBytes > stickerLimit)
        throw stickerText::SizeError("A figurinha não coube no limite de 999 KB.");
    setStickerBrand(output,stickerLimit-audioBytes);
    try {
        wa.request({{"op","send_sticker"},{"chat",chat},{"id",replyId},{"path",output.string()},
                    {"audio",seconds > 0 ? audio.string() : Text{}},{"seconds",seconds}},65s);
    } catch (const std::exception& error) {
        std::osyncstream(std::clog) << "[STICKER_SEND_FAILED] " << error.what() << '\n';
        throw InputError("⚠️ A figurinha ficou pronta, mas o WhatsApp não confirmou o envio.");
    }
}
