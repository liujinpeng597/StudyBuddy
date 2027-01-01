#pragma once

// Windows x64. Bump the format when scoring or candidate eligibility changes.
// Store only numeric inputs and pre-ranking rows. Postings are derived on load.
namespace relationIndex {
using Scope = unsigned long long;
constexpr size_t limit = 2 * 1024 * 1024;
constexpr std::string_view magic = "KVALI-REL-1";
inline std::mutex disk;

inline std::filesystem::path slot(Scope scope) {
    // The supervised core runs in the desktop profile. Bound disk use even
    // when files disappear or the first topic in a group changes.
    const std::filesystem::path dir = L"relations-v1";
    if (!CreateDirectoryW(dir.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) return {};
    const auto attrs = GetFileAttributesW(dir.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES || !(attrs & FILE_ATTRIBUTE_DIRECTORY) ||
        (attrs & FILE_ATTRIBUTE_REPARSE_POINT)) return {};
    auto file = dir / (std::to_string(scope % 256) + ".idx");
    const auto flags = GetFileAttributesW(file.c_str());
    if (flags != INVALID_FILE_ATTRIBUTES && (flags & FILE_ATTRIBUTE_REPARSE_POINT)) return {};
    return file;
}

inline void save(Scope scope, const Snapshot& index) {
    std::string data(magic);
    auto put = [&](auto value) { data.append(reinterpret_cast<const char*>(&value), sizeof(value)); };
    put(scope);
    put(static_cast<int>(index.docs.size()));
    for (size_t i = 0; i < index.docs.size(); ++i) {
        const auto& doc = index.docs[i];
        put(doc.order);
        put(static_cast<int>(doc.terms.size()));
        for (const auto& t : doc.terms) {
            put(t.id);
            put(t.weight);
            put(static_cast<unsigned char>(t.title));
        }
        put(static_cast<int>(doc.blocked.size()));
        for (int target : doc.blocked) put(target);
        put(static_cast<int>(index.rows[i].size()));
        for (const auto& m : index.rows[i]) {
            put(m.target);
            put(m.score);
        }
        if (data.size() > limit) return;
    }
    std::lock_guard lock(disk);
    const auto file = slot(scope);
    if (!file.empty()) snapshot::save(file, data, limit);
}

inline Snapshot load(Scope scope) {
    kvali::Payload bytes;
    {
        std::lock_guard lock(disk);
        const auto file = slot(scope);
        if (file.empty()) return {};
        bytes = snapshot::load(file, limit);
    }
    std::string_view data(*bytes);
    if (!data.starts_with(magic)) return {};
    data.remove_prefix(magic.size());
    auto get = [&](auto& value) {
        if (data.size() < sizeof(value)) return false;
        std::memcpy(&value, data.data(), sizeof(value));
        data.remove_prefix(sizeof(value));
        return true;
    };
    Scope key;
    int n;
    if (!get(key) || key != scope || !get(n) || n < 2 || n > 20000) return {};
    Snapshot index;
    index.docs.resize(n);
    index.rows.resize(n);
    index.cost = n;
    auto count = [&](int& value, int max) {
        return get(value) && value >= 0 && value <= max && (index.cost += value) <= 200000;
    };
    for (int i = 0; i < n; ++i) {
        auto& doc = index.docs[i];
        int size;
        if (!get(doc.order) || !count(size, 48)) return {};
        for (int j = 0; j < size; ++j) {
            Term t{};
            unsigned char title;
            if (!get(t.id) || !get(t.weight) || !std::isfinite(t.weight) || t.weight < 0 ||
                t.weight > 1 || !get(title) || title > 1) return {};
            t.title = title != 0;
            doc.terms.push_back(t);
            auto& bucket = index.postings[t.id];
            if (bucket.size() <= 32) bucket.push_back({i, t.weight, t.title});
        }
        if (!count(size, n)) return {};
        for (int j = 0; j < size; ++j) {
            int target;
            if (!get(target) || target < 0 || target >= n) return {};
            doc.blocked.insert(target);
        }
        if (!count(size, n - 1)) return {};
        for (int j = 0; j < size; ++j) {
            Match m{i, 0};
            if (!get(m.target) || m.target < 0 || m.target >= n || m.target == i ||
                !get(m.score) || !std::isfinite(m.score) || m.score < 0.1) return {};
            index.rows[i].push_back(m);
        }
    }
    if (!data.empty()) return {};
    return index;
}
} // namespace relationIndex
