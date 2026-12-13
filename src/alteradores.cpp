#include "alteradores.hpp"
#include <algorithm>
#include <array>

namespace {
enum class Kind { voice, mp3, video, gif };
struct Effect {
    std::string_view command;
    Kind kind;
    std::string_view video;
    std::string_view audio;
};
constexpr std::array effects{
    Effect{"estourar",Kind::voice,"","equalizer=f=90:width_type=o:width=2:g=30"},
    Effect{"audiocontrario",Kind::voice,"","areverse"},
    Effect{"audiolento",Kind::voice,"","atempo=0.8"},
    Effect{"audiorapido",Kind::voice,"","aresample=44100,atempo=0.9,asetrate=95100"},
    Effect{"grave",Kind::voice,"","atempo=0.9,asetrate=44100"},
    Effect{"grave2",Kind::voice,"","aresample=44100,atempo=1.6,asetrate=22100"},
    Effect{"bass",Kind::voice,"","equalizer=f=20:width_type=o:width=2:g=15"},
    Effect{"bass2",Kind::voice,"","equalizer=f=94:width_type=o:width=2:g=30"},
    Effect{"bass3",Kind::voice,"","equalizer=f=20:width_type=o:width=2:g=15"},
    Effect{"vozmenino",Kind::voice,"","aresample=44100,atempo=1.06,asetrate=55125"},
    Effect{"esquilo",Kind::voice,"","aresample=44100,atempo=0.7,asetrate=65100"},
    Effect{"videocontrario",Kind::video,"fps=20,reverse","areverse"},
    Effect{"videolento",Kind::video,"setpts=2*PTS","atempo=0.5"},
    Effect{"videorapido",Kind::video,"setpts=0.5*PTS","atempo=2"},
    Effect{"tomp3",Kind::mp3,"",""},
    Effect{"togif",Kind::gif,"",""},
};
const Effect* find(std::string_view command) {
    if (command=="toaudio" || command=="toáudio") command="tomp3";
    if (command=="tovideo") command="togif";
    if (command=="reversevid" || command=="reverse") command="videocontrario";
    if (command=="audioreverse") command="audiocontrario";
    const auto item=std::find_if(effects.begin(),effects.end(),[&](const auto& effect){return effect.command==command;});
    return item==effects.end() ? nullptr : &*item;
}
constexpr auto formats="mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,mp3,aac,wav,flac,gif";
constexpr auto maxMediaBytes=32*1024*1024;
}

bool alteradores::matches(std::string_view command) { return find(command)!=nullptr; }

Text alteradores::menu(const Text& p) {
    return "🎛️ *ALTERADORES DO P7*\n"
        "Responda ao áudio, vídeo ou figurinha com o comando.\n\n"
        "🎧 *Áudio*\n" +
        p+"estourar — deixa o som estourado\n"+
        p+"audiocontrario — toca de trás pra frente\n"+
        p+"audiolento · "+p+"audiorapido\n"+
        p+"grave · "+p+"grave2\n"+
        p+"bass · "+p+"bass2 · "+p+"bass3\n"+
        p+"vozmenino · "+p+"esquilo\n\n"
        "🎬 *Vídeo*\n"+
        p+"videocontrario — inverte o vídeo\n"+
        p+"videolento · "+p+"videorapido\n\n"
        "🔄 *Conversão*\n"+
        p+"tomp3 — vídeo ou áudio para MP3\n"+
        p+"togif — vídeo ou figurinha animada para GIF\n"+
        p+"toimg — figurinha para foto";
}

void alteradores::run(const Config& cfg, Transport& wa, const Json& event, const Text& command, const Text& prefix) {
    const auto* effect=find(command);
    if (!effect) return;
    const auto& quoted=event.contains("quote") ? event.at("quote") : Json{};
    const auto& source=quoted.is_object() ? quoted : event;
    const auto kind=source.value("kind",Text{});
    const bool voice=effect->kind==Kind::voice, mp3=effect->kind==Kind::mp3, gif=effect->kind==Kind::gif;
    if (!(kind=="audio" && (voice || mp3)) && !(kind=="video" && !voice) && !(kind=="sticker" && gif)) {
        const auto expected=voice ? "um áudio" : mp3 ? "um vídeo ou áudio" : gif ? "um vídeo ou uma figurinha animada" : "um vídeo";
        throw InputError("Responda a " + Text(expected) + " com *" + prefix + command + "*.");
    }

    Temp tmp(cfg.state);
    auto input=tmp.dir/(kind=="sticker" ? "source.webp" : "source");
    const auto result=tmp.dir/(voice ? "effect.ogg" : mp3 ? "effect.mp3" : "effect.mp4");
    const auto chat=event.at("chat");
    const auto replyId=event.at("id");
    wa.request({{"op","download"},{"chat",chat},{"id",source.at("id")},{"path",input.string()},
        {"visualOnly",kind=="sticker"}},30s);
    if (fs::file_size(input)>maxMediaBytes) throw InputError("Essa mídia é grande demais.");
    if (kind=="sticker") {
        const auto frames=tmp.dir/"animation.gif";
        runProcess({"magick","-limit","memory","128MiB","-limit","map","256MiB","-limit","disk","512MiB",
            "webp:"+input.string(),"-coalesce",frames.string()},20s);
        input=frames;
    }
    const bool reversing=effect->command=="videocontrario";
    bool videoAudio=false;
    if (effect->kind==Kind::video) {
        const auto probe=tmp.dir/"probe.json";
        runProcess({"ffprobe","-v","error","-protocol_whitelist","file,pipe","-format_whitelist",formats,
            "-show_entries","stream=codec_type:format=duration","-of","json",input.string()},8s,probe);
        const auto info=Json::parse(fileBytes(probe,64*1024));
        for (const auto& stream:info.at("streams")) if(stream.value("codec_type",Text{})=="audio") videoAudio=true;
        const auto duration=info.value("format",Json::object()).value("duration",Text{});
        if (reversing && !duration.empty() && duration!="N/A" && std::stod(duration)>30)
            throw InputError("Escolha um vídeo de até 30 segundos para inverter.");
    }
    std::vector<Text> args{"ffmpeg","-v","error","-nostdin","-protocol_whitelist","file,pipe",
        "-format_whitelist",formats,"-threads","2","-filter_threads","1"};
    if (reversing) args.insert(args.end(),{"-t","30"});
    args.insert(args.end(),{"-i",input.string()});
    if (voice || mp3) {
        args.insert(args.end(),{"-map","0:a:0","-vn"});
        if (!effect->audio.empty()) args.insert(args.end(),{"-af",Text(effect->audio)});
        if (voice) args.insert(args.end(),{"-c:a","libopus","-b:a","48k","-ar","48000"});
        else args.insert(args.end(),{"-c:a","libmp3lame","-q:a","3"});
    } else {
        const Text side=reversing ? "480" : "720";
        auto vf="scale=w=min("+side+"\\,iw):h=min("+side+"\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2";
        if (!effect->video.empty()) vf += ","+Text(effect->video);
        args.insert(args.end(),{"-map","0:v:0","-vf",vf,"-c:v","libx264","-preset","veryfast",
            "-crf","23","-pix_fmt","yuv420p","-movflags","+faststart","-threads","2"});
        if (videoAudio && !gif)
            args.insert(args.end(),{"-map","0:a:0","-af",Text(effect->audio),"-c:a","aac","-b:a","96k"});
        else args.push_back("-an");
    }
    args.push_back(result.string());
    try { runProcess(args,40s); }
    catch (const ProcessError&) {
        throw InputError(mp3 ? "Escolha um vídeo que tenha som ou mande um áudio." :
            "Esse arquivo não deu pra alterar. Responda a outra mídia com o comando.");
    }
    const auto bytes=fs::file_size(result);
    if (!bytes || bytes>maxMediaBytes) throw InputError("O arquivo ficou grande demais. Use um trecho menor.");
    wa.request({{"op","send_file"},{"chat",chat},{"id",replyId},{"path",result.string()},
        {"kind",voice||mp3 ? "audio" : "video"},{"mime",voice ? "audio/ogg; codecs=opus" : mp3 ? "audio/mpeg" : "video/mp4"},
        {"ptt",voice},{"gifPlayback",gif}},45s);
}
