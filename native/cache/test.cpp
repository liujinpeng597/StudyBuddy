#include "../search/snapshot.h"
#include <iostream>
#include <stdexcept>
#include <thread>
#include <vector>

void check(bool ok) {
    if (!ok) throw std::runtime_error("Cache invariant failed");
}

int main() {
    const auto item = std::make_shared<const std::string>(128, 'x');
    const auto size = item->capacity();
    kvali::CacheManager cache(2 * size);
    const kvali::FileStamp stamp{1, 2, 3, 4, 5};
    cache.remember("A", stamp, item);
    cache.remember("B", stamp, item);
    auto held = cache.find("A", stamp, size);
    cache.remember("C", stamp, item);
    check(!cache.find("B", stamp, size) && cache.find("A", stamp, size));
    check(cache.stats().evictions == 1 && cache.stats().bytes == size * 2);
    auto changed = stamp;
    ++changed.changed;
    check(!cache.find("A", changed, size) && *held == *item);
    check(!cache.find("C", stamp, 1) && cache.stats().bytes == 0);
    cache.remember("D", stamp, std::make_shared<const std::string>(3 * size, 'y'));
    check(!cache.find("D", stamp, 4 * size));

    // Same path across readers, independent shards across threads.
    std::vector<std::jthread> workers;
    for (int t = 0; t < 8; ++t) workers.emplace_back([&, t] {
        for (int i = 0; i < 2000; ++i) {
            const std::filesystem::path key(std::to_string((i + t) % 11));
            std::lock_guard lock(cache.io(key));
            cache.remember(key, stamp, item);
            if (auto hit = cache.find(key, stamp, size)) check(*hit == *item);
            if (i % 5 == 0) cache.invalidate(key);
            check(cache.stats().bytes <= 2 * size);
        }
    });
    workers.clear();

    const std::filesystem::path file = L"cache-test.idx";
    check(!std::filesystem::exists(file));
    std::string value = "first";
    snapshot::save(file, value);
    auto reader = snapshot::load(file);
    check(*reader == value && *snapshot::load(file) == value);
    check(kvali::snapshots().stats().hits == 1);
    value = "other";
    snapshot::save(file, value);
    check(*reader == "first" && *snapshot::load(file) == value);
    std::filesystem::remove(file);
    check(snapshot::load(file)->empty());
    std::cout << "LRU, capacity, active readers, 16000 concurrent operations and disk invalidation passed\n";
}
