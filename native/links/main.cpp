#include <iostream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#include <cstdint>
#include <mutex>
#include <set>
#include <sstream>
#include <charconv>
#include <stdexcept>

namespace {
using namespace std;
struct Note {
    string path, title;
    vector<string> targets;
    vector<int> out;
    set<int> incoming;
};
struct Name {
    set<int> paths, suffixes, titles, readers;
    int resolve() const {
        if (!paths.empty()) return *paths.rbegin();
        if (!suffixes.empty()) return *suffixes.begin();
        return titles.size()==1 ? *titles.begin() : -1;
    }
};
struct Index {
    string revision;
    vector<Note> rows;
    unordered_map<string,Name> names;
    unordered_set<int> dirty;

    // Readers include unresolved references: a new file can activate an old link.
    void candidate(const string& key, set<int> Name::*field, int i, bool add) {
        auto& name = names[key];
        int before=name.resolve();
        if (add) (name.*field).insert(i);
        else (name.*field).erase(i);
        if (before!=name.resolve()) dirty.insert(name.readers.begin(),name.readers.end());
        if (!add) prune(key);
    }
    void prune(const string& key) {
        auto& n=names.at(key);
        if (n.paths.empty() && n.titles.empty() && n.suffixes.empty() && n.readers.empty())
            names.erase(key);
    }
    void bind(int i, bool add) {
        auto& row=rows[i];
        candidate(row.path,&Name::paths,i,add);
        candidate(row.title,&Name::titles,i,add);
        for (auto p=row.path.find('/');p!=string::npos;p=row.path.find('/',p+1))
            candidate(row.path.substr(p+1),&Name::suffixes,i,add);
    }
    void unlink(int i) {
        for (int j:rows[i].out) rows[j].incoming.erase(i);
        rows[i].out.clear();
    }
    void change(int i, Note next) {
        auto& old=rows[i];
        bool renamed=old.path!=next.path || old.title!=next.title;
        if (renamed && !old.path.empty()) bind(i,false);
        for (const auto& key:old.targets) {
            names.at(key).readers.erase(i);
            prune(key);
        }
        unlink(i);
        next.incoming=move(old.incoming);
        old=move(next);
        if (renamed && !old.path.empty()) bind(i,true);
        for (auto& key:old.targets) names[key].readers.insert(i);
        dirty.insert(i);
    }
    void refresh(int count) {
        for (int i:dirty) {
            if (i>=count) continue;
            unlink(i);
            for (auto& key:rows[i].targets) {
                int j=names.at(key).resolve();
                if (j>=0 && j!=i && rows[j].incoming.insert(i).second) rows[i].out.push_back(j);
            }
        }
        rows.resize(count);
        dirty.clear();
    }
};
mutex gate;
Index current;

int number(const string& s) {
    int n;
    auto [end,ec]=from_chars(s.data(),s.data()+s.size(),n);
    if (ec!=errc{} || end!=s.data()+s.size() || n<0 || n>100000) throw invalid_argument("links");
    return n;
}
string query(string& bytes) {
    size_t pos=0;
    auto take=[&] {
        auto end=bytes.find('\0',pos);
        if (end==string::npos) throw invalid_argument("links");
        auto field=bytes.substr(pos,end-pos);
        pos=end+1;
        return field;
    };
    auto base=take(), next=take();
    int count=number(take()), focus=number(take());
    if (focus>=count || next.size()!=32) return "reset";
    lock_guard lock(gate);
    if (!base.empty() && current.revision!=base) return "reset";
    try {
        if (base.empty()) current=Index{};
        auto& rows=current.rows;
        for (int i=int(rows.size());i>count;--i) current.change(i-1,{});
        if (count>int(rows.size())) rows.resize(count);
        while (pos<bytes.size()) {
            int i=number(take());
            Note row;
            row.path=take();
            row.title=take();
            if (i>=count || row.path.empty() || row.path.size()>16384) throw invalid_argument("links");
            istringstream input(take());
            unordered_set<string> seen;
            for (string key;getline(input,key);)
                if (seen.insert(key).second) row.targets.push_back(key);
            current.change(i,move(row));
        }
        current.refresh(count);
        current.revision=next;
        ostringstream result;
        auto emit=[&](const auto& list) {
            result << '[';
            bool first=true;
            for (auto i:list) {
                if (!first) result << ',';
                result << i;
                first=false;
            }
            result << ']';
        };
        result << '[';
        emit(rows[focus].out);
        result << ',';
        emit(rows[focus].incoming);
        result << ']';
        return result.str();
    } catch (...) {
        current=Index{};
        return "reset";
    }
}
}

void linksService(std::istream& in, std::ostream& out) {
    uint32_t size;
    if (!in.read(reinterpret_cast<char*>(&size),4) || size > (16u<<20)) return;
    std::string bytes(size,0);
    if (in.read(bytes.data(),size)) out << query(bytes) << '\n' << std::flush;
}
