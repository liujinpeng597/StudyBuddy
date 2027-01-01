#include "scheduler.h"
#include <array>
#include <chrono>
#include <iostream>

using namespace std::chrono_literals;
void check(bool ok) {
    if (!ok) throw std::runtime_error("scheduler test failed");
}

int main() {
    kvali::Scheduler pool(4);
    const auto caller = std::this_thread::get_id();
    std::atomic_bool ranOnWorker = false;
    std::promise<void> started;
    auto signal = started.get_future();
    pool.ranges(1000, 10, [&](size_t, size_t) {
        if (std::this_thread::get_id() == caller) {
            check(signal.wait_for(2s) == std::future_status::ready);
        } else if (!ranOnWorker.exchange(true)) started.set_value();
    });
    check(ranOnWorker);

    std::array<std::atomic_int, 1027> seen{};
    for (int round = 0; round < 100; ++round) {
        pool.ranges(seen.size(), 13, [&](size_t begin, size_t end) {
            for (auto i = begin; i < end; ++i) ++seen[i];
        });
    }
    for (auto& value : seen) check(value == 100);
    pool.ranges(0, 1, [](size_t, size_t) { check(false); });

    bool failed = false;
    try {
        pool.ranges(2000, 1, [](size_t i, size_t) {
            if (i == 5) throw std::logic_error("cancel remaining work");
        });
    } catch (const std::logic_error&) { failed = true; }
    check(failed);
    pool.submit([&] { pool.submit([] {}).get(); }).get();
    kvali::Scheduler serial(1);
    serial.submit([&] { check(std::this_thread::get_id() == caller); }).get();

    // Hold the only worker and fill both queue slots. Further work must run
    // on the producer, then teardown must finish the queued tasks.
    std::atomic_int completed = 0;
    {
        kvali::Scheduler limited(2);
        std::promise<void> running, release;
        auto gate = release.get_future();
        auto blocker = limited.submit([&] { running.set_value(); gate.wait(); });
        running.get_future().wait();
        limited.submit([&] { ++completed; });
        limited.submit([&] { ++completed; });
        auto overflow = limited.submit([&] { check(std::this_thread::get_id() == caller); });
        release.set_value();
        blocker.get();
        overflow.get();
    }
    check(completed == 2);
    std::cout << "Worker participation, exactly-once, cancellation, nesting, saturation and shutdown passed\n";
}
