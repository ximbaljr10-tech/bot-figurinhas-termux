#include "sticker_texts.hpp"
#include <algorithm>
#include <cmath>
#include <iomanip>
#include <sstream>

namespace stickerText {
Text missingMedia(const Text& command) {
    return "⚠️ Marque uma *imagem ou vídeo* e responda com *" + command +
        "*. Sem a mídia marcada, não consigo fazer a figurinha. Você também pode enviar a mídia com *" +
        command + "* na legenda.";
}
Text tooLong(double seconds) {
    const auto shown = std::ceil(seconds*10.0)/10.0;
    std::ostringstream clock;
    clock.imbue(std::locale::classic());
    clock << std::fixed << std::setprecision(std::floor(shown) == shown ? 0 : 1) << shown;
    auto label = clock.str();
    std::replace(label.begin(),label.end(),'.',',');
    return "⏱️ Esse vídeo tem *" + label + " segundos*. Eu só faço figurinhas com vídeos de *até " +
        std::to_string(maxVideoSeconds) + " segundos*. Corte o vídeo e mande de novo.";
}
Text cropHelp(const Text& prefix) {
    return "✂️ Responda a uma *figurinha* com *" + prefix + "cortar*.";
}
}
