#include "../search/snapshot.h"
#include <bcrypt.h>
#include <algorithm>
#include <fstream>
#include <iostream>
#include <set>
#include <sstream>

namespace {
namespace fs = std::filesystem;
const fs::path store = "backups-v1";
constexpr size_t blockSize = 1024 * 1024;
void require(bool ok) { if (!ok) throw std::runtime_error("backup failed"); }
bool digits(const std::string& s) {
    return s.size() == 13 && s.find_first_not_of("0123456789") == s.npos;
}
void plain(const fs::path& p) {
    auto attrs = GetFileAttributesW(p.c_str());
    require(attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_REPARSE_POINT));
}
std::string hash(const std::string& bytes) {
    UCHAR buf[32];
    require(BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0,
        (PUCHAR)bytes.data(), DWORD(bytes.size()), buf, sizeof buf) == 0);
    std::string hex;
    for (auto b : buf) {
        hex += snapshot::shards[b >> 4];
        hex += snapshot::shards[b & 15];
    }
    return hex;
}
fs::path object(const std::string& key) {
    require(key.size()==64 && key.find_first_not_of(snapshot::shards)==key.npos);
    return store / (key + ".blk");
}
fs::path manifest(const std::string& id) {
    require(digits(id));
    return store / (id + ".bak");
}
void writeChecked(const fs::path& file, std::string& bytes) {
    require(!bytes.empty() && bytes.size() <= snapshot::maxShard);
    snapshot::save(file, bytes);
    require(*snapshot::load(file) == bytes);
}
std::vector<std::string> list() {
    std::vector<std::string> ids;
    for (const auto& f : fs::directory_iterator(store)) {
        auto p = f.path();
        if (p.extension()==".bak" && digits(p.stem().string())) ids.push_back(p.stem().string());
    }
    std::sort(ids.rbegin(), ids.rend());
    return ids;
}

// Each encrypted manifest is independent. Only blocks no retained manifest
// references may be collected, and only after a verified publication.
void collect(const std::string& pinned) {
    auto ids = list();
    if (ids.size() <= 7) return;
    std::set<std::string> keep;
    for (size_t i=0; i<ids.size(); ++i) {
        if (i>=7 && ids[i]!=pinned) continue;
        auto data = snapshot::load(manifest(ids[i]));
        require(data->starts_with("KVB1\n"));
        std::istringstream lines(*data);
        std::string line;
        while (std::getline(lines,line)) if (line.starts_with("B "))
            keep.insert(object(line.substr(2)).filename().string());
    }
    for (size_t i=7; i<ids.size(); ++i) if (ids[i]!=pinned) fs::remove(manifest(ids[i]));
    for (auto& item : fs::directory_iterator(store)) {
        auto p = item.path();
        auto name = p.stem().string();
        if (p.extension()==".blk" && name.size()==64 && name.find_first_not_of(snapshot::shards)==name.npos &&
            !keep.contains(p.filename().string())) fs::remove(p);
    }
}

void backup(const fs::path& root, const std::string& id, const std::string& pinned) {
    const bool created = fs::create_directory(store);
    plain(store);
    if (created || fs::is_empty(store)) {
        std::string marker = "Kvali backup store v1";
        writeChecked(store/"owner",marker);
    }
    require(*snapshot::load(store/"owner") == "Kvali backup store v1");
    require(!fs::exists(manifest(id)));
    require(fs::is_directory(root/"db") && fs::file_size(root/"key")==32);
    std::vector<fs::path> paths{"key"};
    for (auto dir : {"db","uploads"}) {
        if (!fs::exists(root/dir)) continue;
        plain(root/dir);
        paths.emplace_back(dir);
        for (auto& f : fs::recursive_directory_iterator(root/dir)) {
            plain(f.path());
            paths.push_back(f.path().lexically_relative(root));
        }
    }
    std::sort(paths.begin(), paths.end());
    std::string text = "KVB1\n";
    size_t added = 0;
    std::set<std::string> checked;
    for (const auto& rel : paths) {
        auto p = root/rel;
        plain(p);
        auto raw = rel.generic_u8string();
        std::string name(raw.begin(),raw.end());
        require(name.find_first_of("\r\n") == name.npos);
        if (fs::is_directory(p)) { text += "D " + name + "\n"; continue; }
        text += "F " + name + "\n";
        auto remaining = fs::file_size(p);
        std::ifstream in(p,std::ios::binary);
        require(in.good());
        while (remaining) {
            std::string data(size_t(std::min<std::uintmax_t>(blockSize,remaining)),0);
            require(bool(in.read(data.data(),data.size())));
            remaining -= data.size();
            auto key = hash(data);
            text += "B " + key + "\n";
            if (checked.insert(key).second && *snapshot::load(object(key)) != data) {
                writeChecked(object(key),data);
                ++added;
            }
        }
        require(in.peek()==EOF && text.size() < snapshot::maxShard);
    }
    auto ids = list();
    if (ids.empty() || *snapshot::load(manifest(ids.front())) != text)
        writeChecked(manifest(id),text);
    collect(pinned);
    std::cout << added << '\n';
}

void restore(const std::string& id, const fs::path& target) {
    plain(store);
    const auto data = snapshot::load(manifest(id));
    require(data->starts_with("KVB1\n") && fs::create_directory(target));
    std::istringstream lines(*data);
    std::string line;
    std::getline(lines,line);
    std::ofstream file;
    while (std::getline(lines,line)) {
        require(line.size()>2 && line[1]==' ');
        auto name = line.substr(2);
        if (line[0]=='B') {
            auto bytes = snapshot::load(object(name));
            require(file.is_open() && !bytes->empty() && hash(*bytes)==name);
            require(bool(file.write(bytes->data(),bytes->size())));
            continue;
        }
        if (file.is_open()) { file.close(); require(file.good()); }
        require(name=="key" || name=="db" || name=="uploads" ||
                name.starts_with("db/") || name.starts_with("uploads/"));
        require(name.find_first_of("\\:\r")==name.npos && name.find('\0')==name.npos);
        fs::path rel(std::u8string(name.begin(),name.end()));
        for (auto& part : rel) require(part!="." && part!=".." && !part.empty());
        auto path = target/rel;
        require(!fs::exists(path));
        if (line[0]=='D') require(fs::create_directory(path));
        else {
            require(line[0]=='F');
            file.open(path,std::ios::binary);
            require(file.good());
        }
    }
    if (file.is_open()) { file.close(); require(file.good()); }
    require(fs::file_size(target/"key")==32 && fs::is_directory(target/"db"));
}
}

int backupCommand(int argc,char** argv) {
    try {
        require(argc==5);
        std::string cmd=argv[1], id=argv[2], profile=argv[3], pin=argv[4];
        require(profile=="base" || digits(profile));
        fs::path root = profile=="base" ? fs::current_path() : fs::current_path()/("recovered-"+profile);
        if (cmd=="--backup") { plain(root); backup(root,id,pin); }
        else { require(cmd=="--restore" && profile!="base"); restore(id,root); }
        return 0;
    } catch (...) { return 1; }
}
