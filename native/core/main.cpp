#define NOMINMAX
#include <windows.h>
#include <psapi.h>
#include "performance.h"
#include <algorithm>
#include <atomic>
#include <filesystem>
#include <iostream>
#include "compute.h"
#include <sstream>
#include <thread>
#include "../cache/manager.h"

void treeService(std::istream&, std::ostream&);
void similarityService(std::istream&, std::ostream&);
void indexService(std::istream&, std::ostream&);
void linksService(std::istream&, std::ostream&);
void historyService(std::istream&, std::ostream&);
void vaultGraphService(std::istream&, std::ostream&);
int graphService(std::istream&, std::ostream&);
void importService(std::istream&, std::ostream&);
void scanService(const std::filesystem::path&, std::istream&, std::ostream&, HANDLE);
void vectorService(std::istream&, std::ostream&, const std::filesystem::path&);
void keywordService(std::istream&, std::ostream&);
int markdownService(std::istream&, std::ostream&);
int relationService(std::istream&, std::ostream&);
void fusionService(std::istream&, std::ostream&);
int searchService(std::istream&, std::ostream&, const std::filesystem::path&);
int watchService(const wchar_t*, HANDLE, std::ostream&, const std::atomic_bool&);

namespace {
using ipc::stopping;

class PipeBuffer : public std::streambuf {
    ipc::Session& session=ipc::Session::self();
    ipc::Job* job=nullptr;
    DWORD transfer(bool write,char* data,DWORD size) {
        return job ? job->transfer(write,data,size) : session.transfer(write,data,size);
    }
    char input[16384], output[16384];

    int_type underflow() override {
        DWORD n=transfer(false,input,sizeof(input));
        if (!n) return traits_type::eof();
        setg(input, input, input + n);
        return traits_type::to_int_type(*gptr());
    }
    int sync() override {
        auto size = static_cast<DWORD>(pptr() - pbase());
        setp(output, output + sizeof(output));
        for (DWORD pos=0;pos<size;) {
            auto n=transfer(true,output+pos,size-pos);
            if (!n) return -1;
            pos+=n;
        }
        return 0;
    }
    int_type overflow(int_type c) override {
        if (sync()) return traits_type::eof();
        if (!traits_type::eq_int_type(c, traits_type::eof())) {
            *pptr() = traits_type::to_char_type(c);
            pbump(1);
        }
        return traits_type::not_eof(c);
    }
public:
    void compute(bool search,std::function<void()> work) {
        auto& worker=ipc::assignWorker(search);
        ipc::Job task{session,std::move(work)};
        job=&task;
        worker.execute(task);
        job=nullptr;
    }
    PipeBuffer() { setp(output, output + sizeof(output)); }
};

void process(std::string_view,HANDLE,std::istream&,std::ostream&);

void dispatch(HANDLE pipe, const std::string& key) {
    PipeBuffer buffer;
    std::istream in(&buffer);
    std::ostream out(&buffer);
    // Each side proves possession of its half before any application data is sent.
    out << key.substr(0, 64) << '\n' << std::flush;
    char header[4096];
    if (!in.getline(header, sizeof(header))) return;
    std::string_view hello(header);
    if (!hello.starts_with(key.substr(64) + " ")) return;
    ipc::Session::self().deadline=0;
    hello.remove_prefix(65);
    if (hello == "performance" || hello == "cache-stats") {
        if (hello == "performance") {
            PROCESS_MEMORY_COUNTERS mem{};
            FILETIME created{}, exited{}, kernel{}, user{};
            HANDLE self = GetCurrentProcess();
            if (!GetProcessMemoryInfo(self, &mem, sizeof(mem)) ||
                !GetProcessTimes(self, &created, &exited, &kernel, &user)) return;
            auto ticks = [](FILETIME t) {
                return (std::uint64_t(t.dwHighDateTime) << 32) | t.dwLowDateTime;
            };
            out << "{\"started\":\"" << ticks(created) << "\",\"timeMs\":" << GetTickCount64()
                << ",\"cpuUs\":" << (ticks(kernel) + ticks(user)) / 10
                << ",\"processors\":" << GetActiveProcessorCount(ALL_PROCESSOR_GROUPS)
                << ",\"rss\":" << mem.WorkingSetSize << ",\"peak\":" << mem.PeakWorkingSetSize
                << ",\"operations\":";
            kvali::perf::report(out);
            out << ",\"cache\":";
        }
        const auto s = kvali::snapshots().stats();
        out << "{\"budget\":" << s.budget << ",\"bytes\":" << s.bytes
            << ",\"hits\":" << s.hits << ",\"misses\":" << s.misses
            << ",\"evictions\":" << s.evictions << ",\"invalidations\":" << s.invalidations
            << ",\"readMicros\":" << s.readMicros << (hello == "performance" ? "}}\n" : "}\n");
    } else if (hello.starts_with("watch ")) {
        std::filesystem::path path(std::u8string(hello.begin() + 6, hello.end()));
        if (!path.is_absolute()) return;
        watchService(path.c_str(), pipe, out, stopping);
    } else if (hello == "rrf") fusionService(in, out);
    else if (hello == "index") indexService(in, out);
    else {
        buffer.compute(hello.starts_with("search "),[&] {
            process(hello,pipe,in,out);
            out.flush();
        });
        return;
    }
    out.flush();
}

void process(std::string_view hello,HANDLE pipe,std::istream& in,std::ostream& out) {
    if (hello.starts_with("scan ")) {
        std::filesystem::path root(std::u8string(hello.begin() + 5, hello.end()));
        scanService(root, in, out, pipe);
    } else if (hello == "vector") vectorService(in, out, {});
    else if (hello == "tree") treeService(in, out);
    else if (hello == "similarity") similarityService(in, out);
    else if (hello == "keywords") keywordService(in, out);
    else if (hello == "import") importService(in, out);
    else if (hello == "links") linksService(in, out);
    else if (hello == "history") historyService(in, out);
    else if (hello == "markdown") markdownService(in, out);
    else if (hello == "relations") relationService(in, out);
    else if (hello == "vault-graph") vaultGraphService(in, out);
    else if (hello == "graph") {
        std::ostringstream result;
        if (graphService(in, result) == 0) out << result.str();
    } else if (hello.starts_with("search ") || hello.starts_with("vector ")) {
        const bool vector = hello.starts_with("vector ");
        auto name = hello.substr(7);
        std::filesystem::path cache;
        if (!name.empty()) {
            if (name.size() != 34 || !name.starts_with(vector ? "vector-v1-" : "search-v1-") ||
                name.substr(10).find_first_not_of("0123456789abcdef") != name.npos) return;
            cache = std::filesystem::current_path() / name;
            const auto attrs = GetFileAttributesW(cache.c_str());
            if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_REPARSE_POINT)) return;
        }
        if (vector) vectorService(in, out, cache);
        else searchService(in, out, cache);
    }
}
} // namespace

int backupCommand(int, char**);
int main(int argc, char** argv) {
    if (argc > 1) return backupCommand(argc, argv);
    std::string id, key;
    if (!std::getline(std::cin, id) || !std::getline(std::cin, key) ||
        id.size() != 48 || key.size() != 128 ||
        (id + key).find_first_not_of("0123456789abcdef") != std::string::npos) return 1;
    const auto name = L"\\\\.\\pipe\\kvali-core-" + std::wstring(id.begin(), id.end());
    ipc::serve(name,key,dispatch);
}
