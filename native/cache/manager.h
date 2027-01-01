#pragma once
#include <array>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <list>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>

namespace kvali {
using Payload = std::shared_ptr<const std::string>;
struct FileStamp {
    std::uint64_t volume, id, size, written, changed;
    bool operator==(const FileStamp&) const = default;
};

// Cached snapshots are immutable. An in-flight reader can finish after eviction.
// The budget counts retained string capacity, not live engine data or active readers.
class CacheManager {
    using Path = std::filesystem::path;
    using Clock = std::chrono::steady_clock;
    struct Entry {
        Path path;
        FileStamp stamp;
        Payload data;
        Clock::time_point used;
    };
    std::list<Entry> lru;
    std::unordered_map<Path, std::list<Entry>::iterator> lookup;
    std::mutex mutex;
    std::array<std::mutex, 32> stripes;

public:
    struct Stats {
        size_t budget, bytes = 0, hits = 0, misses = 0, evictions = 0, invalidations = 0;
        std::uint64_t readMicros = 0;
    };
    explicit CacheManager(size_t budget = 32 * 1024 * 1024) : counters{budget} {}

    // Serialize disk operations on the same shard without holding the LRU lock.
    std::mutex& io(const Path& path) {
        return stripes[std::hash<Path>{}(path) % stripes.size()];
    }

    Payload find(const Path& path, const FileStamp& stamp, size_t limit) {
        std::lock_guard lock(mutex);
        const auto now = Clock::now();
        expire(now);
        auto found = lookup.find(path);
        if (found != lookup.end()) {
            auto item = found->second;
            if (item->stamp == stamp && item->data->size() <= limit) {
                item->used = now;
                lru.splice(lru.begin(), lru, item);
                ++counters.hits;
                return item->data;
            }
            erase(item, true);
        }
        ++counters.misses;
        return {};
    }

    void invalidate(const Path& path) {
        std::lock_guard lock(mutex);
        if (auto found = lookup.find(path); found != lookup.end()) erase(found->second, true);
    }

    void remember(const Path& path, const FileStamp& stamp, const Payload& data) {
        std::lock_guard lock(mutex);
        if (auto found = lookup.find(path); found != lookup.end()) erase(found->second, true);
        const auto cost = data->capacity();
        if (data->empty() || cost > counters.budget) return;
        while (lru.size() >= 512 || counters.bytes > counters.budget - cost)
            erase(std::prev(lru.end()), false);
        lru.push_front({path, stamp, data, Clock::now()});
        lookup.emplace(path, lru.begin());
        counters.bytes += cost;
    }

    void recordRead(std::uint64_t micros) {
        std::lock_guard lock(mutex);
        counters.readMicros += micros;
    }

    Stats stats() {
        std::lock_guard lock(mutex);
        expire(Clock::now());
        return counters;
    }

private:
    Stats counters;
    void erase(std::list<Entry>::iterator item, bool invalidated) {
        counters.bytes -= item->data->capacity();
        lookup.erase(item->path);
        lru.erase(item);
        if (invalidated) ++counters.invalidations;
        else ++counters.evictions;
    }
    void expire(Clock::time_point now) {
        while (!lru.empty() && now - lru.back().used >= std::chrono::minutes(5))
            erase(std::prev(lru.end()), false);
    }
};

inline CacheManager& snapshots() {
    static CacheManager manager;
    return manager;
}
} // namespace kvali
