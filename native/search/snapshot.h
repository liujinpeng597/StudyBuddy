#pragma once
#include <cstdint>
#include <cstring>
#include <filesystem>
#include "../cache/manager.h"
#include <string>
#include <string_view>
#include <vector>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#include <wincrypt.h>
#include <compressapi.h>
#endif

namespace snapshot {
using Grams = std::vector<std::uint16_t>;
struct Document {
    std::string body, revision;
    Grams grams;
};

// Windows x64, v1: records contain a 65-byte revision key, two uint32 lengths,
// normalized UTF-8 text and unique 16-bit trigram buckets. No process-local IDs.
constexpr std::size_t maxShard = 32 * 1024 * 1024;
constexpr std::string_view shards = "0123456789abcdef";
inline bool valid(std::string_view key) {
    return key.size() == 65 && key.find_first_not_of(shards) == key.npos;
}

inline void append(std::string& out, const Document& doc) {
    auto bytes = static_cast<std::uint32_t>(doc.body.size());
    auto count = static_cast<std::uint32_t>(doc.grams.size());
    out += doc.revision;
    out.append(reinterpret_cast<const char*>(&bytes), sizeof(bytes));
    out.append(reinterpret_cast<const char*>(&count), sizeof(count));
    out += doc.body;
    if (count) out.append(reinterpret_cast<const char*>(doc.grams.data()), count * 2);
}

inline bool next(std::string_view& data, Document& doc) {
    if (data.size() < 73) return false;
    doc.revision = data.substr(0, 65);
    std::uint32_t bytes, count;
    std::memcpy(&bytes, data.data() + 65, 4);
    std::memcpy(&count, data.data() + 69, 4);
    data.remove_prefix(73);
    if (!valid(doc.revision) || bytes > 16 * 1024 * 1024 || count > 65536 ||
        count > bytes || data.size() < bytes + count * 2) return false;
    doc.body = data.substr(0, bytes);
    doc.grams.resize(count);
    if (count) std::memcpy(doc.grams.data(), data.data() + bytes, count * 2);
    data.remove_prefix(bytes + count * 2);
    return true;
}

#ifdef _WIN32
// DPAPI binds each authenticated blob to this Windows user. Never write plaintext.
struct Blob : DATA_BLOB {
    Blob() : DATA_BLOB{} {}
    ~Blob() { LocalFree(pbData); }
    Blob(const Blob&) = delete;
    Blob& operator=(const Blob&) = delete;
};

inline std::string decode(HANDLE handle, DWORD size, std::size_t limit) {
    std::string raw(size, '\0');
    DWORD read = 0;
    if (!ReadFile(handle, raw.data(), size, &read, nullptr) || read != size) return {};
    DATA_BLOB input{size, reinterpret_cast<BYTE*>(raw.data())};
    Blob output;
    if (!CryptUnprotectData(&input, nullptr, nullptr, nullptr, nullptr,
                            CRYPTPROTECT_UI_FORBIDDEN, &output) || output.cbData > limit) return {};
    DECOMPRESSOR_HANDLE decoder{};
    if (!CreateDecompressor(COMPRESS_ALGORITHM_XPRESS_HUFF, nullptr, &decoder)) return {};
    SIZE_T sizeOut = 0;
    Decompress(decoder, output.pbData, output.cbData, nullptr, 0, &sizeOut);
    std::string text;
    if (sizeOut && sizeOut <= limit) {
        text.resize(sizeOut);
        if (!Decompress(decoder, output.pbData, output.cbData, text.data(), text.size(), &sizeOut) ||
            sizeOut != text.size()) text.clear();
    }
    CloseDecompressor(decoder);
    return text;
}

inline kvali::Payload load(const std::filesystem::path& file, std::size_t limit = maxShard) {
    auto& cache = kvali::snapshots();
    const auto path = std::filesystem::absolute(file).lexically_normal();
    std::lock_guard lock(cache.io(path));
    // Check identity and change time on the very handle we read. Do not follow
    // replacement links or reuse plaintext after a file is removed or replaced.
    struct Reader {
        HANDLE h;
        ~Reader() { if (h != INVALID_HANDLE_VALUE) CloseHandle(h); }
    } reader{CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                         FILE_FLAG_OPEN_REPARSE_POINT, nullptr)};
    BY_HANDLE_FILE_INFORMATION info{};
    FILE_BASIC_INFO times{};
    if (reader.h == INVALID_HANDLE_VALUE || !GetFileInformationByHandle(reader.h, &info) ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) || info.nFileSizeHigh ||
        !info.nFileSizeLow || info.nFileSizeLow > limit + 4096) {
        cache.invalidate(path);
        return std::make_shared<const std::string>();
    }
    const bool reliable = GetFileInformationByHandleEx(reader.h, FileBasicInfo, &times, sizeof(times))
        && times.ChangeTime.QuadPart && (info.nFileIndexHigh || info.nFileIndexLow);
    const kvali::FileStamp stamp{info.dwVolumeSerialNumber,
        (std::uint64_t(info.nFileIndexHigh) << 32) | info.nFileIndexLow, info.nFileSizeLow,
        std::uint64_t(times.LastWriteTime.QuadPart), std::uint64_t(times.ChangeTime.QuadPart)};
    if (reliable) {
        if (auto hit = cache.find(path, stamp, limit)) return hit;
    } else cache.invalidate(path);
    const auto start = std::chrono::steady_clock::now();
    auto data = std::make_shared<const std::string>(decode(reader.h, info.nFileSizeLow, limit));
    cache.recordRead(std::chrono::duration_cast<std::chrono::microseconds>(
        std::chrono::steady_clock::now() - start).count());
    if (reliable && !data->empty()) cache.remember(path, stamp, data);
    return data;
}

inline void save(const std::filesystem::path& file, std::string& data, std::size_t limit = maxShard) {
    auto& cache = kvali::snapshots();
    const auto path = std::filesystem::absolute(file).lexically_normal();
    std::lock_guard lock(cache.io(path));
    cache.invalidate(path);
    if (data.empty() || data.size() > limit) {
        DeleteFileW(file.c_str());
        return;
    }
    COMPRESSOR_HANDLE encoder{};
    if (!CreateCompressor(COMPRESS_ALGORITHM_XPRESS_HUFF, nullptr, &encoder)) return;
    SIZE_T size = 0;
    Compress(encoder, data.data(), data.size(), nullptr, 0, &size);
    std::vector<BYTE> packed(size);
    bool compressed = size && Compress(encoder, data.data(), data.size(), packed.data(), size, &size);
    CloseCompressor(encoder);
    if (!compressed || size > limit) return;
    DATA_BLOB input{static_cast<DWORD>(size), packed.data()};
    Blob output;
    if (!CryptProtectData(&input, nullptr, nullptr, nullptr, nullptr,
                          CRYPTPROTECT_UI_FORBIDDEN, &output)) return;
    const auto temp = file.wstring() + L".tmp";
    // A single desktop service owns this cache. CREATE_NEW never follows a stale link.
    DeleteFileW(temp.c_str());
    HANDLE h = CreateFileW(temp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                           FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return;
    DWORD written = 0;
    bool ok = WriteFile(h, output.pbData, output.cbData, &written, nullptr) &&
              written == output.cbData && FlushFileBuffers(h);
    CloseHandle(h);
    if (!ok || !MoveFileExW(temp.c_str(), file.c_str(), MOVEFILE_REPLACE_EXISTING))
        DeleteFileW(temp.c_str());
}
#endif
} // namespace snapshot
