#include <cstdint>
#include <iostream>
#include <string>
#include <unordered_map>
#include <vector>

// A cursor belongs to the consumer's committed snapshot. The planner never
// advances it: a failed application must be able to replay the exact range.
void indexService(std::istream& in, std::ostream& out) {
    std::int64_t cursor, head;
    int kind, count;
    if (!(in >> kind >> cursor >> head >> count) ||
        (kind!=1 && kind!=2 && kind!=4) || cursor<0 || head<cursor ||
        count<0 || count>4096 || head-cursor!=count) {
        out << "reset\n";
        return;
    }
    std::unordered_map<std::string,int> impact;
    std::vector<std::string> order;
    for (int i=0;i<count;++i) {
        std::int64_t revision;
        std::string id;
        int flags;
        if (!(in >> revision) || revision!=cursor+i+1) {
            out << "reset\n";
            return;
        }
        in.width(38);
        if (!(in >> id >> flags) || flags<1 || flags>15 ||
            id.size()!=36 || id.find_first_not_of("0123456789abcdef-")!=id.npos) {
            out << "reset\n";
            return;
        }
        auto [it,first]=impact.try_emplace(id,flags);
        if (first) order.push_back(id);
        else it->second |= flags;
    }
    bool reorder=false;
    for (const auto& id:order)
        if ((impact[id]&kind) && (impact[id]&8)) reorder=true;
    out << (reorder ? "sort" : "patch");
    for (const auto& id:order) if (impact[id]&kind) out << ' ' << id;
    out << '\n';
}
