#pragma once
#include "common.hpp"

namespace stickerText {
inline constexpr int maxVideoSeconds = 30;
inline constexpr int acceptedVideoSeconds = 31;

struct SizeError : InputError { using InputError::InputError; };

Text missingMedia(const Text& command);
Text tooLong(double seconds);
Text cropHelp(const Text& prefix);
inline constexpr char cropFailed[] = "⚠️ Não consegui recortar essa figurinha. Responda a uma figurinha recente e tente de novo.";
inline constexpr char imageTooLarge[] = "⚠️ Essa imagem não coube como figurinha sem perder muita qualidade. Tente outra imagem.";
inline constexpr char imageFailed[] = "⚠️ Não consegui fazer a figurinha dessa imagem. Envie a foto novamente.";
inline constexpr char videoFailed[] = "⚠️ Não consegui converter esse vídeo neste celular. Confira o arquivo ou envie um trecho menor.";
inline constexpr char videoTooLarge[] = "⚠️ A figurinha ficou acima do limite mesmo com compressão. Corte um trecho menor do vídeo.";
}
