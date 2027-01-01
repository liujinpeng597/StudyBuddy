#pragma once
#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <mutex>
#include <ostream>

namespace kvali::perf {
enum Op { Index, Search, Vector, Markdown, Relations, Layout, GraphCache, Import, Count };
inline constexpr const char* names[Count] = {
    "index", "search", "vector", "markdown", "relations", "layout", "graphCache", "importBatch"
};
struct Samples {
    std::mutex lock;
    std::array<std::uint64_t, 256> us{};
    std::uint64_t count = 0;
};
inline Samples samples[Count];

struct Timer {
    using Clock = std::chrono::steady_clock;
    Op op;
    Clock::time_point start = Clock::now();
    ~Timer() {
        const auto elapsed = std::chrono::duration_cast<std::chrono::microseconds>(Clock::now() - start);
        auto& s = samples[op];
        std::lock_guard guard(s.lock);
        s.us[s.count++ % s.us.size()] = elapsed.count();
    }
};

// Copy under the per-operation lock. Percentiles are computed only on demand.
inline void report(std::ostream& out) {
    out << '{';
    for (int i = 0; i < Count; ++i) {
        auto& s = samples[i];
        std::unique_lock guard(s.lock);
        auto values = s.us;
        const auto count = s.count;
        guard.unlock();
        const auto n = std::min<std::uint64_t>(count, values.size());
        std::sort(values.begin(), values.begin() + n);
        auto percentile = [&](size_t p) { return n ? values[(n * p - 1) / 100] : 0; };
        if (i) out << ',';
        out << '"' << names[i] << "\":{\"count\":" << count
            << ",\"p50\":" << percentile(50) << ",\"p95\":" << percentile(95) << '}';
    }
    out << '}';
}
} // namespace kvali::perf
