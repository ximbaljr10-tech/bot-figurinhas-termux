#include <webp/demux.h>
#include <webp/encode.h>
#include <webp/mux.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <deque>
#include <future>
#include <thread>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <vector>

using Bytes = std::vector<uint8_t>;

struct Area {
  int left, top, width, height, size;
  Area() = default;
  Area(int x, int y, int side) : left(x), top(y), width(side), height(side), size(side) {}
  Area(int x, int y, int w, int h, int side) : left(x), top(y), width(w), height(h), size(side) {}
};

struct Bounds {
  int l, t, r = -1, b = -1;
  void add(int x, int y) {
    l = std::min(l, x); t = std::min(t, y);
    r = std::max(r, x); b = std::max(b, y);
  }
};

struct Picture {
  WebPPicture value{};
  Picture() {
    if (!WebPPictureInit(&value)) throw std::runtime_error("WebP ABI");
    value.use_argb = 1;
  }
  ~Picture() { WebPPictureFree(&value); }
};

static WebPConfig config(int quality) {
  WebPConfig c;
  if (!WebPConfigInit(&c)) throw std::runtime_error("WebP ABI");
  c.quality = quality;
  c.method = 2;
  c.alpha_quality = 100;
  c.use_sharp_yuv = 1;
  return c;
}

static void picture(Picture& pic, const uint8_t* rgba, int stride, Area box) {
  pic.value.width = box.width;
  pic.value.height = box.height;
  const int side = std::min(box.size, 512);
  if (!WebPPictureImportRGBA(&pic.value, rgba + box.top * stride + box.left * 4, stride) ||
      ((box.width != side || box.height != side) && !WebPPictureRescale(&pic.value, side, side)))
    throw std::runtime_error("WebP pixels");
}

static Bytes still(Picture& pic, const WebPConfig& c) {
  WebPMemoryWriter writer;
  WebPMemoryWriterInit(&writer);
  pic.value.writer = WebPMemoryWrite;
  pic.value.custom_ptr = &writer;
  const bool ok = WebPEncode(&c, &pic.value);
  const auto free_mem = std::unique_ptr<uint8_t, decltype(&WebPFree)>(writer.mem, WebPFree);
  if (!ok) throw std::runtime_error("WebP encode");
  return Bytes(writer.mem, writer.mem + writer.size);
}

class Sticker {
  std::unique_ptr<WebPAnimDecoder, decltype(&WebPAnimDecoderDelete)> decoder_;
public:
  WebPAnimInfo info{};
  explicit Sticker(const Bytes& data) : decoder_([&] {
    WebPData source{data.data(), data.size()};
    WebPAnimDecoderOptions options;
    if (!WebPAnimDecoderOptionsInit(&options)) return static_cast<WebPAnimDecoder*>(nullptr);
    options.color_mode = MODE_RGBA;
    return WebPAnimDecoderNew(&source, &options);
  }(), WebPAnimDecoderDelete) {
    if (!decoder_ || !WebPAnimDecoderGetInfo(decoder_.get(), &info) ||
        !info.canvas_width || !info.canvas_height || info.canvas_width > 1024 ||
        info.canvas_height > 1024 || info.frame_count > 1000)
      throw std::runtime_error("WebP input");
  }
  uint32_t flags() const {
    return WebPDemuxGetI(WebPAnimDecoderGetDemuxer(decoder_.get()), WEBP_FF_FORMAT_FLAGS);
  }
  std::pair<int,int> window(int start, int end) const {
    WebPIterator frame{};
    if (!WebPDemuxGetFrame(WebPAnimDecoderGetDemuxer(decoder_.get()), 1, &frame))
      throw std::runtime_error("WebP frames");
    int selected = 0, duration = 0;
    do {
      const int from = duration;
      duration += frame.duration;
      if (std::min(end, std::max(duration, from + 8)) > std::max(start, from)) ++selected;
    } while (duration < end && WebPDemuxNextFrame(&frame));
    WebPDemuxReleaseIterator(&frame);
    return {duration,selected};
  }
  template<class Handle> void frames(Handle handle) {
    WebPAnimDecoderReset(decoder_.get());
    int previous = 0;
    for (unsigned index = 0; index < info.frame_count; ++index) {
      uint8_t* rgba = nullptr;
      int end = 0;
      if (!WebPAnimDecoderGetNext(decoder_.get(), &rgba, &end)) throw std::runtime_error("WebP decode");
      if (!handle(index, rgba, previous, end)) break;
      previous = end;
    }
  }
};

static Area center(Sticker& sticker) {
  const int w = sticker.info.canvas_width, h = sticker.info.canvas_height;
  Bounds alpha{w, h}, color{w, h};
  bool uniform = true;
  const unsigned middle = sticker.info.frame_count / 2;
  sticker.frames([&](unsigned index, const uint8_t* rgba, int, int) {
    if (index != 0 && index != middle) return true;
    const auto pixel = [&](int x, int y) { return rgba + 4 * (y * w + x); };
    for (auto corner : {pixel(w - 1, 0), pixel(0, h - 1), pixel(w - 1, h - 1)})
      for (int c = 0; c < 3; ++c) uniform &= std::abs(corner[c] - rgba[c]) <= 18;
    for (int y = 0; y < h; ++y) {
      for (int x = 0; x < w; ++x) {
        const auto p = pixel(x, y);
        if (p[3] <= 16) continue;
        alpha.add(x, y);
        if (std::abs(p[0] - rgba[0]) + std::abs(p[1] - rgba[1]) + std::abs(p[2] - rgba[2]) > 60)
          color.add(x, y);
      }
    }
    return index < middle;
  });
  const bool full = alpha.l == 0 && alpha.t == 0 && alpha.r == w - 1 && alpha.b == h - 1;
  if (uniform && full && color.r >= color.l && (color.l > .08 * w || color.t > .08 * h ||
      color.r < .92 * w || color.b < .92 * h)) alpha = color;
  if (alpha.r < alpha.l) alpha = {0, 0, w - 1, h - 1};
  const int maxSide = std::min(w, h);
  const int side = std::clamp(int(std::ceil(1.06 * std::min(alpha.r - alpha.l + 1,
      alpha.b - alpha.t + 1))), std::min(32, maxSide), maxSide);
  return {std::clamp(int(std::lround((alpha.l + alpha.r + 1 - side) / 2.0)), 0, w - side),
          std::clamp(int(std::lround((alpha.t + alpha.b + 1 - side) / 2.0)), 0, h - side), side};
}

static Area stretchArea(Sticker& sticker) {
  const int width = sticker.info.canvas_width, height = sticker.info.canvas_height;
  // Animation frames can cover only part of the canvas even if no frame
  // has an alpha chunk and the container does not set ALPHA_FLAG.
  if (!(sticker.flags() & (ALPHA_FLAG | ANIMATION_FLAG)))
    return {0, 0, width, height, std::max(width, height)};
  Bounds visible{width, height};
  sticker.frames([&](unsigned, const uint8_t* rgba, int, int) {
    for (int y = 0; y < height; ++y) {
      for (int x = 0; x < width; ++x) {
        if (rgba[(y * width + x) * 4 + 3] != 0) visible.add(x, y);
      }
    }
    return visible.l != 0 || visible.t != 0 || visible.r != width - 1 || visible.b != height - 1;
  });
  if (visible.r < visible.l) return {0, 0, width, height, std::max(width, height)};

  const int contentWidth = visible.r - visible.l + 1;
  const int contentHeight = visible.b - visible.t + 1;
  return {visible.l, visible.t, contentWidth, contentHeight, std::max(contentWidth, contentHeight)};
}

static Bytes render(Sticker& sticker, Area box, int start, int end, int quality, bool animate) {
  auto c = config(quality);
  if (!animate) {
    Picture pic;
    bool found = false;
    sticker.frames([&](unsigned, const uint8_t* rgba, int from, int to) {
      if (std::min(end, std::max(to, from + 8)) <= std::max(start, from)) return true;
      picture(pic, rgba, sticker.info.canvas_width * 4, box);
      found = true;
      return false;
    });
    if (!found) throw std::runtime_error("WebP trim");
    return still(pic, c);
  }
  WebPAnimEncoderOptions options;
  if (!WebPAnimEncoderOptionsInit(&options)) throw std::runtime_error("WebP ABI");
  options.anim_params.loop_count = sticker.info.loop_count;
  options.allow_mixed = 0;
  const int side = std::min(box.size, 512);
  const auto encoder = std::unique_ptr<WebPAnimEncoder, decltype(&WebPAnimEncoderDelete)>(
      WebPAnimEncoderNew(side, side, &options), WebPAnimEncoderDelete);
  if (!encoder) throw std::runtime_error("WebP encoder");
  int time = 0;
  sticker.frames([&](unsigned, const uint8_t* rgba, int from, int to) {
    const int duration = std::min(end, std::max(to, from + 8)) - std::max(start, from);
    if (duration > 0) {
      Picture pic;
      picture(pic, rgba, sticker.info.canvas_width * 4, box);
      if (!WebPAnimEncoderAdd(encoder.get(), &pic.value, time, &c)) throw std::runtime_error("WebP frame");
      time += std::max(8, duration);
    }
    return to < end;
  });
  WebPData encoded{};
  if (!time || !WebPAnimEncoderAdd(encoder.get(), nullptr, time, nullptr) ||
      !WebPAnimEncoderAssemble(encoder.get(), &encoded)) throw std::runtime_error("WebP mux");
  const auto free_mem = std::unique_ptr<uint8_t, decltype(&WebPFree)>(const_cast<uint8_t*>(encoded.bytes), WebPFree);
  return Bytes(encoded.bytes, encoded.bytes + encoded.size);
}

struct SquarePreset { int size; int quality; bool lossless = false; };

static WebPConfig squareConfig(SquarePreset preset) {
  auto c = config(preset.quality);
  if (preset.lossless && !WebPConfigLosslessPreset(&c, 0)) throw std::runtime_error("WebP lossless");
  c.alpha_quality = 100;
  return c;
}

static Bytes squareFrame(const Bytes& pixels, int width, int height, SquarePreset preset, const WebPConfig& c) {
  Picture pic;
  picture(pic, pixels.data(), width * 4, {0, 0, width, height, preset.size});
  return still(pic,c);
}

static Bytes extractPixels(const uint8_t* rgba, int stride, Area box) {
  const size_t rowBytes = static_cast<size_t>(box.width) * 4;
  Bytes pixels(rowBytes * box.height);
  const uint8_t* first = rgba + box.top * stride + box.left * 4;
  for (int y = 0; y < box.height; ++y)
    std::memcpy(pixels.data() + y * rowBytes, first + y * stride, rowBytes);
  return pixels;
}

static Bytes encodeSquare(Sticker& sticker, Area box, SquarePreset preset, int start, int end,
                          size_t budget, bool animate) {
  const auto c = squareConfig(preset);
  const auto mux = std::unique_ptr<WebPMux,decltype(&WebPMuxDelete)>(WebPMuxNew(),WebPMuxDelete);
  const WebPMuxAnimParams params{sticker.info.bgcolor, static_cast<int>(sticker.info.loop_count)};
  if (!mux || (animate && (WebPMuxSetAnimationParams(mux.get(),&params) != WEBP_MUX_OK ||
                            WebPMuxSetCanvasSize(mux.get(),preset.size,preset.size) != WEBP_MUX_OK)))
    throw std::runtime_error("WebP square mux");
  const auto workers = std::clamp(std::thread::hardware_concurrency(),1u,8u);
  struct Pending { std::future<Bytes> encoded; int duration; };
  std::deque<Pending> pending;
  size_t bytes = 48;
  Bytes output;
  bool fits = true;
  auto finish = [&] {
    auto frame = pending.front().encoded.get();
    const auto duration = pending.front().duration;
    pending.pop_front();
    if (!animate) {
      if (frame.size() <= budget) output = std::move(frame);
      return !output.empty();
    }
    bytes += frame.size() + 16;
    if (bytes > budget) return false;
    WebPMuxFrameInfo info{};
    info.bitstream = {frame.data(),frame.size()};
    info.duration = duration;
    info.id = WEBP_CHUNK_ANMF;
    info.blend_method = WEBP_MUX_NO_BLEND;
    if (WebPMuxPushFrame(mux.get(),&info,1) != WEBP_MUX_OK) throw std::runtime_error("WebP square frame");
    return true;
  };
  sticker.frames([&](unsigned, const uint8_t* rgba, int from, int to) {
    const int duration = std::min(end, std::max(to, from + 8)) - std::max(start, from);
    if (duration > 0) {
      pending.push_back({std::async(animate && workers > 1 ? std::launch::async : std::launch::deferred,
        squareFrame, extractPixels(rgba,sticker.info.canvas_width * 4,box),
        box.width,box.height,preset,std::cref(c)),duration});
      if (!animate || pending.size() >= workers) fits = finish();
    }
    return animate && fits && to < end;
  });
  while (fits && !pending.empty()) fits = finish();
  if (!fits || !animate) return output;
  WebPData encoded{};
  if (WebPMuxAssemble(mux.get(),&encoded) != WEBP_MUX_OK) throw std::runtime_error("WebP square assembly");
  const auto free_mem = std::unique_ptr<uint8_t,decltype(&WebPFree)>(const_cast<uint8_t*>(encoded.bytes),WebPFree);
  if (encoded.size > budget) return {};
  return Bytes(encoded.bytes, encoded.bytes + encoded.size);
}

static Bytes renderSquare(Sticker& sticker, Area box, int start, int end, size_t budget, int frames) {
  const int largest = std::min(box.size,512);
  std::vector<Bytes> samples;
  const auto total = sticker.info.frame_count;
  const unsigned stride = std::max(1u,total/5);
  sticker.frames([&](unsigned index,const uint8_t* rgba,int from,int to) {
    if (to >= start && index % stride == stride/2)
      samples.push_back(extractPixels(rgba,sticker.info.canvas_width*4,box));
    return samples.size() < 5 && to < end && from < end;
  });
  auto estimate = [&](SquarePreset preset) {
    const auto c = squareConfig(preset);
    if (samples.empty()) return static_cast<double>(budget);
    size_t bytes = 0;
    for (const auto& pixels : samples)
      bytes += squareFrame(pixels,box.width,box.height,preset,c).size() + 16;
    return static_cast<double>(bytes) / samples.size() * frames + 48;
  };

  const SquarePreset exact{largest,100,true};
  if (frames == 1 || estimate(exact) <= budget * .93) {
    auto output = encodeSquare(sticker,box,exact,start,end,budget,frames > 1);
    if (!output.empty()) return output;
  }
  struct Tier { int percent; int minQ; int maxQ; };
  static constexpr Tier tiers[] = {
    {100,56,92},{88,52,88},{76,48,86},{64,44,84},
    {52,40,80},{42,34,76},{32,28,72},{24,22,68},{16,18,62},
  };
  const double target = budget * .93;
  for (const auto& tier : tiers) {
    const int side = std::max(1,(largest*tier.percent+50)/100);
    if (estimate({side,tier.minQ}) > target) continue;
    int lo = tier.minQ, hi = tier.maxQ, best = tier.minQ;
    while (hi - lo > 2) {
      const int mid = (lo + hi) / 2;
      if (estimate({side,mid}) <= target) { best = mid; lo = mid; }
      else hi = mid;
    }
    auto output = encodeSquare(sticker,box,{side,best},start,end,budget,frames > 1);
    if (!output.empty()) return output;
    if (best > tier.minQ + 4) {
      output = encodeSquare(sticker,box,{side,std::max(tier.minQ,best-10)},start,end,budget,frames > 1);
      if (!output.empty()) return output;
    }
  }
  static constexpr std::pair<int,int> fallbackSteps[] = {{12,24},{9,20},{6,18}};
  for (const auto& [percent,quality] : fallbackSteps) {
    const SquarePreset preset{std::max(1,(largest*percent+50)/100),quality};
    auto output = encodeSquare(sticker,box,preset,start,end,budget,frames > 1);
    if (!output.empty()) return output;
  }
  return {};
}

int main(int argc, char** argv) try {
  if (argc == 2 && std::string(argv[1]) == "photo") {
    Bytes rgba(512 * 512 * 4);
    if (!std::cin.read(reinterpret_cast<char*>(rgba.data()), rgba.size())) return 1;
    Picture pic;
    picture(pic, rgba.data(), 512 * 4, {0, 0, 512});
    const Bytes result = still(pic, config(85));
    std::cout.write(reinterpret_cast<const char*>(result.data()), result.size());
    return !std::cout;
  }
  const bool firstFrame = argc == 4 && std::string(argv[1]) == "frame";
  if (argc != 10 && !firstFrame) return 1;
  std::ifstream source(argv[2], std::ios::binary | std::ios::ate);
  const auto size = source.tellg();
  if (size <= 0 || size > 32 * 1024 * 1024) return 1;
  Bytes input(static_cast<size_t>(size));
  source.seekg(0);
  if (!source.read(reinterpret_cast<char*>(input.data()), size)) return 1;
  Sticker sticker(input);
  const int w = sticker.info.canvas_width, h = sticker.info.canvas_height;
  if (firstFrame) {
    std::ofstream out(argv[3], std::ios::binary | std::ios::trunc);
    sticker.frames([&](unsigned, const uint8_t* rgba, int, int) {
      uint8_t* encoded{};
      const auto bytes = WebPEncodeLosslessRGBA(rgba, w, h, w * 4, &encoded);
      const auto pixels = std::unique_ptr<uint8_t, decltype(&WebPFree)>(encoded, WebPFree);
      if (!bytes) throw std::runtime_error("WebP frame");
      out.write(reinterpret_cast<const char*>(encoded), bytes);
      return false;
    });
    return !out;
  }
  Area box;
  const std::string mode(argv[1]);
  if (mode == "center") box = center(sticker);
  else if (mode == "stretch") box = stretchArea(sticker);
  else if (mode == "crop") {
    const double x = std::stod(argv[4]), y = std::stod(argv[5]), zoom = std::stod(argv[6]);
    if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(zoom) ||
        x < 0 || x > 1 || y < 0 || y > 1 || zoom <= 0 || zoom > 1) return 1;
    const int side = std::max(1, int(std::floor(std::min(w, h) * zoom)));
    box = {int(std::lround((w - side) * x)), int(std::lround((h - side) * y)), side};
  } else return 1;
  const int start = std::stoi(argv[7]), end = std::stoi(argv[8]);
  const int requested = std::stoi(argv[9]);
  if (start < 0 || end <= start || requested < 1000 || requested > 999000) return 1;
  const auto [duration,selected] = sticker.window(start,end);
  if (!selected) return 1;
  const bool animated = selected > 1;
  Bytes output;
  if (start == 0 && end >= duration && box.left == 0 && box.top == 0 && box.width == w && box.height == h && w == h &&
      box.size <= 512 && input.size() <= static_cast<size_t>(requested))
    output = std::move(input);
  else if (mode == "stretch") {
    output = renderSquare(sticker, box, start, end, requested, selected);
  } else {
    const auto limit = static_cast<size_t>(requested);
    if (!animated) {
      output = render(sticker, box, start, end, 94, false);
      if (output.size() > limit) {
        int lo = 36, hi = 92;
        Bytes best;
        while (hi - lo > 3) {
          const int mid = (lo + hi) / 2;
          auto cand = render(sticker, box, start, end, mid, false);
          if (cand.size() <= limit) { best = std::move(cand); lo = mid; }
          else hi = mid;
        }
        output = std::move(best);
      }
    } else {
      auto tryQ = [&](int q) {
        auto cand = render(sticker, box, start, end, q, true);
        if (cand.size() <= limit) { output = std::move(cand); return true; }
        return false;
      };
      if (!tryQ(88)) {
        if (tryQ(64)) tryQ(76);
        else if (tryQ(48)) tryQ(56);
        else tryQ(36);
      }
    }
  }
  if (output.empty() || output.size() > static_cast<size_t>(requested)) return 2;
  std::ofstream out(argv[3], std::ios::binary | std::ios::trunc);
  out.write(reinterpret_cast<const char*>(output.data()), output.size());
  if (!out) return 1;
  std::cout << (animated ? "animated" : "static") << '\n';
  return 0;
} catch (const std::exception& e) {
  std::cerr << e.what() << '\n';
  return 1;
}
