#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <filesystem>
#include <algorithm>
#include <iostream>
#include <memory>
#include <unordered_map>
#include "../scheduler/scheduler.h"
#include "../core/performance.h"

namespace {
namespace fs = std::filesystem;
constexpr DWORD limit = 5 * 1024 * 1024;
void check(bool ok) {
    if (!ok) throw std::runtime_error("Incomplete vault scan");
}

std::string utf8(const fs::path& path) {
    auto bytes = path.generic_u8string();
    return {bytes.begin(), bytes.end()};
}

fs::path fromUtf8(const std::string& value) {
    fs::path result(std::u8string(value.begin(), value.end()));
    return result.make_preferred();
}

struct Entry {
    char kind;
    std::string path;
    std::string revision;
};
using Cache = std::unordered_map<std::string, std::string>;

std::vector<Entry> list(const fs::path& root, const fs::path& relative) {
    auto dir = relative.empty() ? root : root / relative;
    check(fs::canonical(dir) == dir);
    std::vector<Entry> entries;
    for (const auto& item : fs::directory_iterator(dir)) {
        auto name = item.path().filename();
        auto path = utf8(relative / name);
        check(path.find_first_of("\r\n\t") == std::string::npos);
        auto attrs = GetFileAttributesW(item.path().c_str());
        check(attrs != INVALID_FILE_ATTRIBUTES);
        char kind = 'S';
        check(name.native().front() != L' ' && name.native().back() != L' ' && name.native().back() != L'.');
        if (name.native().front() != L'.' && _wcsicmp(name.c_str(), L"node_modules") &&
            !(attrs & FILE_ATTRIBUTE_REPARSE_POINT)) {
            if (attrs & FILE_ATTRIBUTE_DIRECTORY) kind = 'D';
            else {
                auto ext = name.extension();
                if (_wcsicmp(ext.c_str(), L".md") && _wcsicmp(ext.c_str(), L".markdown")) continue;
                kind = 'F';
            }
        }
        entries.push_back({kind, std::move(path), {}});
    }
    return entries;
}

std::string stamp(HANDLE file, DWORD& size) {
    FILE_BASIC_INFO basic{};
    BY_HANDLE_FILE_INFORMATION info{};
    check(GetFileInformationByHandle(file, &info) &&
          GetFileInformationByHandleEx(file, FileBasicInfo, &basic, sizeof basic) &&
          !(info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)));
    size = info.nFileSizeHigh ? limit + 1 : info.nFileSizeLow;
    return "n:" + std::to_string(info.dwVolumeSerialNumber) + ":" +
        std::to_string(info.nFileIndexHigh) + ":" + std::to_string(info.nFileIndexLow) + ":" +
        std::to_string(size) + ":" + std::to_string(basic.LastWriteTime.QuadPart) + ":" +
        std::to_string(basic.ChangeTime.QuadPart) + ":";
}

void inspect(const fs::path& file, Entry& entry, const Cache& cache, std::vector<UCHAR>* output = nullptr) {
    HANDLE h = CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
    check(h != INVALID_HANDLE_VALUE);
    std::unique_ptr<void, decltype(&CloseHandle)> guard(h, CloseHandle);
    std::wstring actual(file.native().size() + 5, L'\0');
    auto count = GetFinalPathNameByHandleW(h, actual.data(), static_cast<DWORD>(actual.size()), 0);
    check(count && count < actual.size());
    actual.resize(count);
    check(actual == L"\\\\?\\" + file.native());
    DWORD size;
    auto prefix = stamp(h, size);
    if (size > limit) {
        entry.kind = 'L';
        return;
    }
    auto old = cache.find(entry.path);
    if (old != cache.end() && old->second.starts_with(prefix)) {
        entry.revision = old->second;
        return;
    }
    std::vector<UCHAR> data(size);
    DWORD read = 0;
    if (size) check(ReadFile(h, data.data(), size, &read, nullptr) && read == size);
    check(prefix == stamp(h, size));
    UCHAR hash[32]{};
    check(BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0, data.data(), size, hash, sizeof hash) == 0);
    if (output) *output = std::move(data);
    entry.revision = prefix;
    constexpr char hex[] = "0123456789abcdef";
    for (auto c : hash) {
        entry.revision += hex[c >> 4];
        entry.revision += hex[c & 15];
    }
}
} // namespace

// Accept only staged Markdown under this profile. The scan reader checks the
// opened handle's final path, type, size and identity before returning bytes.
void importService(std::istream& in, std::ostream& out) {
    unsigned count;
    if (!(in >> count) || !count || count > 4 || in.get() != '\n') return;
    struct Item { fs::path file; std::string checksum; std::vector<UCHAR> bytes; };
    std::vector<Item> items(count);
    const auto root = fs::current_path() / "uploads";
    for (auto& item : items) {
        std::string key;
        if (!std::getline(in, item.checksum) || item.checksum.size() != 64 ||
            !std::getline(in, key) || key.size() > 4096 || !key.starts_with("users/") ||
            key.find_first_of("\\:\r") != key.npos || key.find('\0') != key.npos) return;
        auto relative = fromUtf8(key);
        if (relative.has_root_path() || relative.lexically_normal() != relative) return;
        auto ext = relative.extension();
        if (_wcsicmp(ext.c_str(), L".md") && _wcsicmp(ext.c_str(), L".markdown")) return;
        item.file = root / relative;
    }
    {
        kvali::perf::Timer timer{kvali::perf::Import};
        kvali::parallelRanges(count, 1, [&](size_t begin, size_t end) {
            for (auto i = begin; i < end; ++i) {
                auto& item = items[i];
                Entry entry{};
                inspect(item.file, entry, {}, &item.bytes);
                check(!item.bytes.empty() && entry.revision.ends_with(item.checksum) &&
                      std::find(item.bytes.begin(), item.bytes.end(), 0) == item.bytes.end());
            }
        });
    }
    // No partial output on failure. Binary framing preserves BOM, CRLF and UTF-8.
    for (const auto& item : items) out << item.bytes.size() << ' ';
    out << '\n';
    for (const auto& item : items)
        out.write(reinterpret_cast<const char*>(item.bytes.data()), item.bytes.size());
}

// Only emit a commit record after every directory and file task has succeeded.
void scanService(const fs::path& root, std::istream& in, std::ostream& out, HANDLE pipe) {
    check(root.is_absolute() && root.root_name().native().size() == 2);
    Cache cache;
    std::string line;
    while (std::getline(in, line) && !line.empty()) {
        auto sep = line.find('\t');
        check(sep != line.npos && cache.size() < 30000);
        cache.emplace(line.substr(sep + 1), line.substr(0, sep));
    }
    check(in.good());
    std::vector<fs::path> level(1);
    std::vector<Entry> entries;
    while (!level.empty()) {
        std::vector<std::vector<Entry>> groups(level.size());
        kvali::parallelRanges(level.size(), 1, [&](size_t i, size_t) {
            check(PeekNamedPipe(pipe, nullptr, 0, nullptr, nullptr, nullptr));
            groups[i] = list(root, level[i]);
        });
        level.clear();
        for (auto& group : groups) for (auto& entry : group) {
            if (entry.kind == 'D') level.push_back(fromUtf8(entry.path));
            entries.push_back(std::move(entry));
        }
    }
    kvali::parallelRanges(entries.size(), 8, [&](size_t first, size_t last) {
        check(PeekNamedPipe(pipe, nullptr, 0, nullptr, nullptr, nullptr));
        for (auto i = first; i < last; ++i) {
            auto& e = entries[i];
            if (e.kind == 'F') inspect(root / fromUtf8(e.path), e, cache);
        }
    });
    for (auto& e : entries) out << e.kind << '\t' << e.path << '\t' << e.revision << '\n';
    out << "END\t" << entries.size() << '\n';
}
