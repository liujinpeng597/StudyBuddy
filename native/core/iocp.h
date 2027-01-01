#pragma once
#include <windows.h>
#include <atomic>
#include <array>
#include <list>
#include <iostream>
#include <algorithm>
#include <thread>
#include <string>
#include <cstdlib>

// Each port has one owner. A fiber always resumes on its original thread.
// No session can have two outstanding operations on the same OVERLAPPED.
namespace ipc {
inline std::atomic_bool stopping{false};
inline std::atomic_uint active{0};
using Handler = void(*)(HANDLE,const std::string&);

struct Session {
    HANDLE pipe = INVALID_HANDLE_VALUE;
    HANDLE port;
    void* loop;
    const std::string& secret;
    Handler handler;
    void* fiber = nullptr;
    OVERLAPPED op{};
    DWORD transferred = 0;
    bool done = false;
    bool expired = false;
    ULONGLONG deadline = 0;

    Session(HANDLE p, void* owner, const std::string& key, Handler fn)
        : port(p), loop(owner), secret(key), handler(fn) {}
    Session(const Session&)=delete;
    ~Session() {
        if (fiber) {
            DeleteFiber(fiber);
            --active;
        }
        if (pipe!=INVALID_HANDLE_VALUE) CloseHandle(pipe);
    }
    static Session& self() { return *static_cast<Session*>(GetFiberData()); }
    static VOID WINAPI run(void* context) {
        auto& s=*static_cast<Session*>(context);
        try { s.handler(s.pipe,s.secret); }
        catch (...) { /* Disconnect just this request after unwinding its stack. */ }
        s.done=true;
        SwitchToFiber(s.loop);
    }

    DWORD transfer(bool writing, char* data, DWORD size) {
        if (stopping || expired) return 0;
        op={};
        BOOL ok=writing ? WriteFile(pipe,data,size,nullptr,&op)
                        : ReadFile(pipe,data,size,nullptr,&op);
        if (!ok && GetLastError()!=ERROR_IO_PENDING) return 0;
        // Even immediate success queues a completion. Always consume it.
        SwitchToFiber(loop);
        return transferred;
    }

    static VOID CALLBACK notified(void* context, BOOLEAN timeout) {
        auto& s=*static_cast<Session*>(context);
        if (!PostQueuedCompletionStatus(s.port,timeout ? WAIT_TIMEOUT : WAIT_OBJECT_0,
                                         reinterpret_cast<ULONG_PTR>(&s),&s.op))
            std::_Exit(2);
    }
    DWORD waitEvent(HANDLE event,DWORD timeout) {
        HANDLE registration{};
        if (!RegisterWaitForSingleObject(&registration,event,notified,this,timeout,WT_EXECUTEONLYONCE))
            return WaitForSingleObject(event,timeout);
        SwitchToFiber(loop);
        UnregisterWaitEx(registration,INVALID_HANDLE_VALUE);
        return transferred;
    }
};

struct Lane {
    HANDLE port=CreateIoCompletionPort(INVALID_HANDLE_VALUE,nullptr,0,1);
    std::list<Session> sessions;
    std::jthread worker;
    ~Lane() {
        if (worker.joinable()) worker.join();
        if (port) CloseHandle(port);
    }
    void listen(const std::wstring& name,const std::string& key,Handler handler,bool first=false) {
        auto& s=sessions.emplace_back(port,nullptr,key,handler);
        s.pipe=CreateNamedPipeW(name.c_str(),PIPE_ACCESS_DUPLEX|FILE_FLAG_OVERLAPPED|
            (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0),
            PIPE_TYPE_BYTE|PIPE_READMODE_BYTE|PIPE_WAIT|PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,65536,65536,0,nullptr);
        auto tag=reinterpret_cast<ULONG_PTR>(&s);
        if (!port || s.pipe==INVALID_HANDLE_VALUE ||
            !CreateIoCompletionPort(s.pipe,port,tag,0)) std::_Exit(2);
        if (!ConnectNamedPipe(s.pipe,&s.op)) {
            auto error=GetLastError();
            if (error==ERROR_IO_PENDING) return;
            // Client connected (or already left) before ConnectNamedPipe.
            if (error!=ERROR_PIPE_CONNECTED && error!=ERROR_NO_DATA) std::_Exit(2);
            if (!PostQueuedCompletionStatus(port,0,tag,&s.op)) std::_Exit(2);
        }
    }
    void serve(const std::wstring& name,const std::string& key,Handler handler) {
        auto loop=ConvertThreadToFiberEx(nullptr,FIBER_FLAG_FLOAT_SWITCH);
        if (!loop) std::_Exit(2);
        while (!sessions.empty()) {
            DWORD delay=INFINITE;
            const auto now=GetTickCount64();
            for (auto& s:sessions) if (s.deadline) {
                if (s.deadline<=now) {
                    s.deadline=0;
                    s.expired=true;
                    CancelIoEx(s.pipe,&s.op);
                } else delay=(std::min)(delay,DWORD(s.deadline-now));
            }
            DWORD bytes=0;
            ULONG_PTR tag=0;
            OVERLAPPED* op=nullptr;
            BOOL ok=GetQueuedCompletionStatus(port,&bytes,&tag,&op,delay);
            if (!op) {
                if (!ok && GetLastError()==WAIT_TIMEOUT) continue;
                if (!ok || !stopping) std::_Exit(2);
                // Keep buffers and handles alive until every cancellation completes.
                for (auto& s:sessions) CancelIoEx(s.pipe,nullptr);
                continue;
            }
            auto& s=*reinterpret_cast<Session*>(tag);
            if (!s.fiber) {
                if (!stopping) listen(name,key,handler);
                if (ok && !stopping) {
                    if (active.fetch_add(1)<64) {
                        s.loop=loop;
                        s.deadline=GetTickCount64()+5000;
                        s.fiber=CreateFiberEx(0,2*1024*1024,FIBER_FLAG_FLOAT_SWITCH,Session::run,&s);
                    }
                    if (!s.fiber) --active;
                }
            }
            if (s.fiber) {
                s.transferred=ok ? bytes : 0;
                SwitchToFiber(s.fiber);
            }
            if (!s.fiber || s.done)
                sessions.remove_if([tag](const Session& item){return reinterpret_cast<ULONG_PTR>(&item)==tag;});
        }
        ConvertFiberToThread();
    }
};

inline void serve(const std::wstring& name,const std::string& key,Handler handler) {
    std::array<Lane,4> lanes;
    bool first=true;
    for (auto& lane:lanes) {
        for (int i=0;i<2;++i) {
            lane.listen(name,key,handler,first);
            first=false;
        }
    }
    for (auto& lane:lanes)
        lane.worker=std::jthread([&lane,&name,&key,handler]{lane.serve(name,key,handler);});
    std::cout << "READY" << std::endl;
    std::cin.get();
    stopping=true;
    for (auto& lane:lanes) PostQueuedCompletionStatus(lane.port,0,0,nullptr);
}
}
