#pragma once
#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <future>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

namespace kvali {

// Each helper processes a single IPC request at a time. The submitting thread
// participates, so reserve at most three extra threads per active process.
class Scheduler {
    using Task = std::packaged_task<void()>;
    std::mutex mutex;
    std::condition_variable ready;
    std::deque<Task> queue;
    std::vector<std::thread> workers;
    bool stopping = false;
    inline static thread_local bool onWorker = false;

    void work() {
        onWorker = true;
        for (;;) {
            Task task;
            {
                std::unique_lock lock(mutex);
                ready.wait(lock, [&] { return stopping || !queue.empty(); });
                if (queue.empty()) return;
                task = std::move(queue.front());
                queue.pop_front();
            }
            task();
        }
    }

public:
    explicit Scheduler(unsigned concurrency = std::thread::hardware_concurrency()) {
        const auto count = std::clamp(concurrency, 1u, 4u) - 1;
        workers.reserve(count);
        for (unsigned i = 0; i < count; ++i) {
            try {
                workers.emplace_back([this] { work(); });
            } catch (const std::system_error&) {
                break; // Thread quota reached: use the remaining workers or run inline.
            }
        }
    }

    ~Scheduler() {
        {
            std::lock_guard lock(mutex);
            stopping = true;
        }
        ready.notify_all();
        for (auto& worker : workers) worker.join();
    }

    template<class F>
    std::future<void> submit(F&& fn) {
        Task task(std::forward<F>(fn));
        auto result = task.get_future();
        {
            std::lock_guard lock(mutex);
            if (stopping) throw std::runtime_error("scheduler stopped");
            // Nested work never waits for a free worker. A full queue applies
            // backpressure by making the producer execute its own task.
            if (!onWorker && queue.size() < workers.size() * 2) {
                queue.push_back(std::move(task));
                ready.notify_one();
                return result;
            }
        }
        task();
        return result;
    }

    template<class F>
    void ranges(std::size_t count, std::size_t grain, F&& run) {
        if (!grain) throw std::invalid_argument("empty task grain");
        if (!count) return;
        if (onWorker || workers.empty() || count <= grain) {
            run(0, count);
            return;
        }
        std::atomic_size_t next{0};
        std::atomic_bool cancelled{false};
        const auto consume = [&] {
            try {
                while (!cancelled.load()) {
                    const auto begin = next.fetch_add(grain);
                    if (begin >= count) break;
                    run(begin, std::min(count, begin + grain));
                }
            } catch (...) {
                cancelled = true;
                throw;
            }
        };
        const auto helpers = std::min(workers.size(), (count - 1) / grain);
        std::vector<std::future<void>> jobs;
        jobs.reserve(helpers);
        std::exception_ptr error;
        try {
            for (std::size_t i = 0; i < helpers; ++i) jobs.push_back(submit(consume));
            consume();
        } catch (...) {
            cancelled = true;
            error = std::current_exception();
        }
        // Always join the entire batch before releasing captured references.
        for (auto& job : jobs) {
            try { job.get(); }
            catch (...) { if (!error) error = std::current_exception(); }
        }
        if (error) std::rethrow_exception(error);
    }
};

inline Scheduler& scheduler() {
    static Scheduler pool;
    return pool;
}

template<class F>
void parallelRanges(std::size_t count, std::size_t grain, F&& run) {
    if (!count) return;
    if (count <= grain) run(0, count);
    else scheduler().ranges(count, grain, std::forward<F>(run));
}

} // namespace kvali
