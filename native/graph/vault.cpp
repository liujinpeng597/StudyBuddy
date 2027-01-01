#include "../core/performance.h"
#include "../search/snapshot.h"
#include <iostream>
#include <map>
#include <mutex>

namespace {
// One profile per core process. Each record has a stable ID, revision and
// compact JSON fields separated by tabs (escaped by JSON.stringify).
constexpr size_t maxBytes = 8 * 1024 * 1024;
std::mutex disk;
using Records = std::map<std::string, std::string>;
struct Part {
    std::string id, revision, data;
    int folder = -1;
    bool dirty = false;
};

std::filesystem::path fileFor(char shard) {
    const std::filesystem::path dir = L"vault-graph-v1";
    if (!CreateDirectoryW(dir.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) return {};
    auto attrs = GetFileAttributesW(dir.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES || !(attrs & FILE_ATTRIBUTE_DIRECTORY) ||
        (attrs & FILE_ATTRIBUTE_REPARSE_POINT)) return {};
    auto file = dir / (std::string(1, shard) + ".idx");
    attrs = GetFileAttributesW(file.c_str());
    if (attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_REPARSE_POINT)) return {};
    return file;
}

Records readRecords(const std::filesystem::path& file) {
    Records records;
    const auto bytes = snapshot::load(file, maxBytes);
    std::string_view data(*bytes);
    if (!data.starts_with("KVG1\n")) return {};
    data.remove_prefix(5);
    while (!data.empty()) {
        const auto end = data.find('\n');
        if (end == data.npos || end < 130) return {};
        records.emplace(data.substr(0, 64), data.substr(64, end - 64));
        data.remove_prefix(end + 1);
    }
    return records;
}

// Read-modify-write only dirty shards. Never hold the disk lock during IPC.
// Keep unrelated records for single-note and partial-folder requests.
void syncParts(std::vector<Part>& parts, bool save) {
    std::map<char, std::vector<Part*>> shards;
    for (auto& p : parts)
        if (!save || p.dirty) shards[p.id.front()].push_back(&p);
    for (auto& [shard, group] : shards) {
        std::lock_guard lock(disk);
        auto file = fileFor(shard);
        if (file.empty()) continue;
        auto records = readRecords(file);
        std::string data = "KVG1\n";
        for (auto* p : group) {
            auto old = records.find(p->id);
            if (!save) {
                if (old != records.end() && old->second.starts_with(p->revision))
                    p->data = old->second.substr(64);
            } else {
                records.erase(p->id);
                if (data.size() + 129 + p->data.size() <= maxBytes)
                    data += p->id + p->revision + p->data + "\n";
            }
        }
        if (!save) continue;
        for (auto& [id, value] : records)
            if (data.size() + 65 + value.size() <= maxBytes) data += id + value + "\n";
        snapshot::save(file, data, maxBytes);
    }
}

void append(std::ostream& out, std::string_view array, bool& first) {
    if (array.size() <= 2) return;
    if (!first) out << ',';
    first = false;
    out << array.substr(1, array.size() - 2);
}
} // namespace

void vaultGraphService(std::istream& in, std::ostream& out) {
    int n, groups;
    if (!(in >> n >> groups) || n < 1 || n > 50000 || groups < 0 || groups > n) return;
    std::vector<Part> parts(n + groups);
    std::vector<std::vector<int>> members(groups);
    for (int i = 0; i < n + groups; ++i) {
        auto& p = parts[i];
        if (!(in >> p.id >> p.revision) || p.id.size() != 64 || p.revision.size() != 64 ||
            p.id.find_first_not_of(snapshot::shards) != p.id.npos) return;
        if (i < n) {
            if (!(in >> p.folder) || p.folder < -1 || p.folder >= groups) return;
            if (p.folder >= 0) members[p.folder].push_back(i);
        }
    }
    if (in.get() != '\n') return;
    {
        kvali::perf::Timer timer{kvali::perf::GraphCache};
        syncParts(parts, false);
    }
    for (int i = 0; i < n + groups; ++i) {
        parts[i].dirty = parts[i].data.empty();
        if (parts[i].dirty) out << i << ' ';
    }
    out << std::endl;
    for (int i = 0; i < n; ++i) {
        auto& p = parts[i];
        if (p.dirty && !std::getline(in, p.data)) return;
        if (p.data.find('\t') == p.data.rfind('\t')) return;
    }
    // Only invalidated folders need topic metadata from unchanged siblings.
    for (int g = 0; g < groups; ++g) {
        auto& p = parts[n + g];
        if (!p.dirty) continue;
        out << '[';
        bool first = true;
        for (int i : members[g]) {
            const auto& data = parts[i].data;
            if (!first) out << ',';
            first = false;
            out << std::string_view(data).substr(data.rfind('\t') + 1);
        }
        out << ']' << std::endl;
        if (!std::getline(in, p.data) || p.data.size() < 2) return;
    }
    syncParts(parts, true);
    // Preserve the original note order, then append folder edges in first-seen order.
    bool first = true;
    out << "{\"nodes\":[";
    for (int i = 0; i < n; ++i) {
        std::string_view data(parts[i].data);
        append(out, data.substr(0, data.find('\t')), first);
    }
    out << "],\"edges\":[";
    first = true;
    for (int i = 0; i < n + groups; ++i) {
        std::string_view data(parts[i].data);
        if (i < n) data.remove_prefix(data.find('\t') + 1);
        append(out, data.substr(0, data.find('\t')), first);
    }
    out << "]}" << std::endl;
}
