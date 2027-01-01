#include <cstdint>
#include <iostream>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

// Folder paths first, then note paths. Node 0 is the invisible root.
// Emit offsets into the original UTF-16 paths, never copy full prefixes.
void treeService(std::istream& in, std::ostream& out) {
    uint32_t header[3]{};
    if (!in.read(reinterpret_cast<char*>(header), sizeof header)) return;
    const auto [bytes, folders, rows] = header;
    if (bytes > 8 * 1024 * 1024 || bytes % 2 || folders > rows || rows > 100000) return;
    std::u16string data(bytes / 2, 0);
    if (!in.read(reinterpret_cast<char*>(data.data()), bytes)) return;
    const std::u16string_view paths(data);
    using Children = std::unordered_map<std::u16string_view, uint32_t>;
    std::vector<Children> trie(1);
    std::vector<uint32_t> result{0};
    std::vector<uint32_t> parents;
    size_t pos = 0;
    for (uint32_t row = 0; row < rows; ++row) {
        const auto end = paths.find(u'\0', pos);
        if (end == paths.npos) return;
        const auto path = paths.substr(pos, end - pos);
        pos = end + 1;
        uint32_t parent = 0;
        size_t start = path.find_first_not_of(u'/');
        while (start != path.npos) {
            const auto stop = path.find(u'/', start);
            const auto next = stop == path.npos ? path.npos : path.find_first_not_of(u'/', stop);
            if (row >= folders && next == path.npos) break;
            const auto name = path.substr(start, stop - start);
            const auto id = static_cast<uint32_t>(trie.size());
            const auto [it, added] = trie[parent].try_emplace(name, id);
            const auto child = it->second;
            if (added) {
                if (id > 100000) return;
                result.insert(result.end(), {parent, row, static_cast<uint32_t>(start),
                                             static_cast<uint32_t>(name.size())});
                trie.emplace_back();
            }
            parent = child;
            start = next;
        }
        if (row >= folders) parents.push_back(parent);
    }
    if (pos != paths.size()) return;
    result[0] = static_cast<uint32_t>(trie.size() - 1);
    result.insert(result.end(), parents.begin(), parents.end());
    out.write(reinterpret_cast<const char*>(result.data()), result.size() * sizeof(uint32_t));
}
