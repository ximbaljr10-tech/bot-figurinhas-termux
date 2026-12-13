#include "sticker_brand.hpp"
#include "sticker_texts.hpp"
#include <array>
#include <fstream>
#include <memory>
#include <webp/mux.h>

namespace {
constexpr char title[] = "Quer fig em vídeo? Acesse psevens.online";
constexpr char publisher[] = ".";
constexpr std::array<unsigned char,22> exifHeader{
    0x49,0x49,0x2a,0x00,0x08,0x00,0x00,0x00,
    0x01,0x00,0x41,0x57,0x07,0x00,0x00,0x00,
    0x00,0x00,0x16,0x00,0x00,0x00,
};

Json metadata(const WebPMux* mux) {
    WebPData chunk{};
    if (WebPMuxGetChunk(mux,"EXIF",&chunk)!=WEBP_MUX_OK || chunk.size<exifHeader.size())
        return Json::object();
    const std::string_view content(reinterpret_cast<const char*>(chunk.bytes),chunk.size);
    const auto jsonStart = content.find('{',20);
    if (jsonStart==content.npos) return Json::object();
    auto fields=Json::parse(content.substr(jsonStart),nullptr,false);
    return fields.is_object() ? fields : Json::object();
}
}

void setStickerBrand(const fs::path& path, size_t maxBytes) {
    const auto raw=fileBytes(path,maxBytes);
    const WebPData source{reinterpret_cast<const uint8_t*>(raw.data()),raw.size()};
    const std::unique_ptr<WebPMux,decltype(&WebPMuxDelete)> mux(WebPMuxCreate(&source,0),WebPMuxDelete);
    if (!mux) throw std::runtime_error("WebP inválido para descrição");
    auto fields=metadata(mux.get());
    if (fields.contains("sticker-pack-name") && fields["sticker-pack-name"]==title &&
        fields.contains("sticker-pack-publisher") && fields["sticker-pack-publisher"]==publisher) return;

    if (!fields.contains("sticker-pack-id") || !fields["sticker-pack-id"].is_string() ||
        fields["sticker-pack-id"].get_ref<const std::string&>().empty())
        fields["sticker-pack-id"]="psevens";
    fields["sticker-pack-name"]=title;
    fields["sticker-pack-publisher"]=publisher;
    if (!fields.contains("emojis") || !fields["emojis"].is_array()) fields["emojis"]=Json::array({""});

    const auto json=fields.dump();
    auto exif=exifHeader;
    const auto length=static_cast<uint32_t>(json.size());
    for (unsigned byte=0;byte<4;++byte)
        exif[14+byte]=static_cast<unsigned char>((length>>(byte*8))&0xff);
    Text buffer(reinterpret_cast<const char*>(exif.data()),exif.size());
    buffer+=json;
    const WebPData tag{reinterpret_cast<const uint8_t*>(buffer.data()),buffer.size()};
    if (WebPMuxSetChunk(mux.get(),"EXIF",&tag,1)!=WEBP_MUX_OK)
        throw std::runtime_error("não foi possível gravar descrição WebP");

    struct Result { WebPData data{}; ~Result() { WebPDataClear(&data); } } output;
    if (WebPMuxAssemble(mux.get(),&output.data)!=WEBP_MUX_OK)
        throw std::runtime_error("não foi possível montar WebP com descrição");
    if (output.data.size>maxBytes)
        throw stickerText::SizeError("A figurinha não coube no limite de 999 KB.");
    std::ofstream file(path,std::ios::binary|std::ios::trunc);
    file.write(reinterpret_cast<const char*>(output.data.bytes),output.data.size);
    file.close();
    if (!file) throw std::runtime_error("não foi possível salvar descrição WebP");
}
