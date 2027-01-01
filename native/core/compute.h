#pragma once
#include "iocp.h"
#include <condition_variable>
#include <functional>
#include <mutex>
#include <utility>

namespace ipc {
// One outstanding handoff per session. Only the IO owner issues pipe operations.
// A suspended compute fiber keeps the stream parser and its buffers alive.
struct Job {
    Session& session;
    std::function<void()> work;
    void* fiber=nullptr;
    void* root=nullptr;
    bool done=false;
    bool writing=false;
    char* data=nullptr;
    DWORD size=0, bytes=0;
    std::atomic_bool published{false};

    DWORD transfer(bool write,char* buffer,DWORD count) {
        if (stopping) return 0;
        writing=write;
        data=buffer;
        size=count;
        SwitchToFiber(root);
        return bytes;
    }
    static VOID WINAPI run(void* context) {
        auto& job=*static_cast<Job*>(context);
        try { if (!stopping) job.work(); }
        catch (...) { /* Failed handlers close only their channel. */ }
        job.done=true;
        SwitchToFiber(job.root);
    }
    void resume(void* loop) {
        root=loop;
        if (!fiber) fiber=CreateFiberEx(0,2*1024*1024,FIBER_FLAG_FLOAT_SWITCH,run,this);
        if (fiber) SwitchToFiber(fiber);
        else done=true;
        if (done && fiber) DeleteFiber(fiber);
        // Copy everything before publication: the IO thread may release Job
        // as soon as it dequeues the completion.
        HANDLE port=session.port;
        auto tag=reinterpret_cast<ULONG_PTR>(&session);
        auto op=&session.op;
        published.store(true,std::memory_order_release);
        if (!PostQueuedCompletionStatus(port,0,tag,op)) std::_Exit(2);
    }
};

class ComputeWorker {
    std::mutex lock;
    std::condition_variable wake;
    // Each of the 64 live sessions can enqueue at most one job.
    std::array<Job*,64> queue{};
    size_t head=0, count=0;
    bool closing=false;
    std::jthread thread;
    void serve() {
        auto loop=ConvertThreadToFiberEx(nullptr,FIBER_FLAG_FLOAT_SWITCH);
        if (!loop) std::_Exit(2);
        for (;;) {
            Job* job;
            {
                std::unique_lock guard(lock);
                wake.wait(guard,[&]{return count || closing;});
                if (!count) break;
                job=queue[head];
                head=(head+1)%queue.size();
                --count;
            }
            job->resume(loop);
        }
        ConvertFiberToThread();
    }
    void submit(Job& job) {
        {
            std::lock_guard guard(lock);
            if (count==queue.size()) std::_Exit(2);
            queue[(head+count)%queue.size()]=&job;
            ++count;
        }
        wake.notify_one();
    }
public:
    ComputeWorker():thread([this]{serve();}) {}
    ~ComputeWorker() {
        {
            std::lock_guard guard(lock);
            closing=true;
        }
        wake.notify_one();
    }
    void execute(Job& job) {
        for (;;) {
            submit(job);
            SwitchToFiber(job.session.loop);
            if (!job.published.exchange(false,std::memory_order_acquire)) std::_Exit(2);
            if (job.done) return;
            job.bytes=job.session.transfer(job.writing,job.data,job.size);
        }
    }
};

inline ComputeWorker& assignWorker(bool search) {
    // Interactive searches should not queue behind layout or bulk imports.
    if (search) {
        static ComputeWorker interactive;
        return interactive;
    }
    static std::array<ComputeWorker,4> workers;
    static std::atomic_uint next{0};
    return workers[next.fetch_add(1,std::memory_order_relaxed)%workers.size()];
}
}
