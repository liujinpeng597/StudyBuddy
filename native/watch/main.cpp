#define NOMINMAX
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <array>
#include <iostream>
#include <set>
#include <string>
#include <string_view>

#ifdef KVALI_CORE
#include "../core/iocp.h"
#endif

// Only file names cross the pipe. The service owns all reads and DB writes.
struct Batch {
    std::set<std::wstring> paths;
    ULONGLONG first = 0, due = 0;
    bool full = false;

    void add(std::wstring_view name = {}, DWORD action = 0) {
        if (full) return;
        if (name.starts_with(L".") || name.find(L"\\.") != name.npos) return;
        auto dot = name.rfind(L'.');
        auto ext = dot == name.npos ? std::wstring{} : std::wstring(name.substr(dot));
        if (_wcsicmp(ext.c_str(), L".md") && _wcsicmp(ext.c_str(), L".markdown")) {
            // A directory move can affect thousands of descendants.
            if (action == FILE_ACTION_MODIFIED) return;
            full = true;
        } else {
            paths.emplace(name);
            if (paths.size() > 256) full = true;
        }
        auto now = GetTickCount64();
        if (!first) first = now;
        due = std::min(first + 1500, now + 450);
    }

    void flush(std::ostream& stream) {
        std::string out;
        for (const auto& path : paths) {
            if (full) break;
            const auto len = static_cast<int>(path.size());
            const auto size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path.data(), len,
                                                  nullptr, 0, nullptr, nullptr);
            if (!size || path.find_first_of(L"\r\n") != path.npos) {
                full = true;
                break;
            }
            std::string bytes(size, '\0');
            WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path.data(), len,
                                bytes.data(), size, nullptr, nullptr);
            out += "P " + bytes + "\n";
        }
        stream << (full ? "F\n" : out + "E\n") << std::flush;
        *this = {};
    }
};

int watchService(const wchar_t* root, HANDLE pipe, std::ostream& stream, const std::atomic_bool& stopping) {
    struct Owner {
        HANDLE h;
        ~Owner() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); }
    };
    HANDLE dir = CreateFileW(root, FILE_LIST_DIRECTORY,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    Owner directory{dir};
    if (dir == INVALID_HANDLE_VALUE) return 2;
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(dir, &info) || (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT))
        return 3;
    alignas(DWORD) std::array<BYTE, 65536> buffer{};
    OVERLAPPED op{};
    op.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    Owner event{op.hEvent};
    if (!op.hEvent) return 4;
    const auto arm = [&] {
        ResetEvent(op.hEvent);
        return ReadDirectoryChangesW(dir, buffer.data(), static_cast<DWORD>(buffer.size()), TRUE,
            FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME |
            FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_SIZE, nullptr, &op, nullptr);
    };
    // The directory request also owns stack storage during fiber suspension.
    struct PendingRead {
        HANDLE directory;
        OVERLAPPED& request;
        ~PendingRead() {
            CancelIoEx(directory,&request);
            DWORD ignored;
            GetOverlappedResult(directory,&request,&ignored,TRUE);
        }
    };
    if (!arm()) return 5;
    PendingRead pending{dir,op};
    stream << "R\n" << std::flush;
    Batch batch;
    for (;;) {
        // A broken input pipe means the desktop service has exited.
        DWORD bytes = 0;
        if (stopping || !PeekNamedPipe(pipe, nullptr, 0, &bytes, nullptr, nullptr)) break;
        auto now = GetTickCount64();
        if (batch.due && now >= batch.due) {
            batch.flush(stream);
            continue;
        }
        DWORD timeout=batch.due ? static_cast<DWORD>(batch.due-now) : 1000;
#ifdef KVALI_CORE
        auto wait=ipc::Session::self().waitEvent(op.hEvent,timeout);
#else
        auto wait=WaitForSingleObject(op.hEvent,timeout);
#endif
        if (wait == WAIT_TIMEOUT) continue;
        if (wait != WAIT_OBJECT_0 || !GetOverlappedResult(dir, &op, &bytes, FALSE)) return 6;
        if (!bytes) batch.add(); // buffer overflow: discard incomplete deltas
        for (DWORD pos = 0; pos < bytes;) {
            auto entry = reinterpret_cast<const FILE_NOTIFY_INFORMATION*>(buffer.data() + pos);
            batch.add({entry->FileName, entry->FileNameLength / sizeof(wchar_t)}, entry->Action);
            if (!entry->NextEntryOffset) break;
            pos += entry->NextEntryOffset;
        }
        if (!arm()) return 7;
    }

    return 0;
}

#ifndef KVALI_CORE
int wmain(int argc, wchar_t** argv) {
    if (argc != 2) return 1;
    return watchService(argv[1], GetStdHandle(STD_INPUT_HANDLE), std::cout, std::atomic_bool{false});
}
#endif
