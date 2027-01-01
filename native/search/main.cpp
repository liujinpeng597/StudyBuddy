#include "../core/performance.h"
#include "snapshot.h"
#include "../scheduler/scheduler.h"
#include <algorithm>
#include <unordered_set>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <sstream>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

#ifdef KVALI_CORE
std::string segmentedQuery(const std::string&);
#endif

using Id = std::uint32_t;
using Text = std::string_view;

class Index {
    // UTF-8 byte trigrams keep punctuation and work without a dictionary.
    // Hash collisions only add candidates; always verify the original text.
    static constexpr std::size_t buckets = 65536;
    std::vector<std::vector<Id>> postings{buckets};
    std::vector<Id> last = std::vector<Id>(buckets, 0);
    std::unordered_map<Id, snapshot::Document> docs;
    std::filesystem::path cache;
    std::unordered_set<char> dirty;
    std::size_t bytes = 0, entries = 0, removed = 0;

    static std::uint16_t gram(Text s, std::size_t i) {
        auto p = reinterpret_cast<const unsigned char*>(s.data() + i);
        return static_cast<std::uint16_t>((p[0] * 257u + p[1]) * 263u + p[2]);
    }

    void index(Id id, snapshot::Document& doc) {
        const Text text = doc.body;
        for (std::size_t i = 0; i + 2 < text.size(); ++i) {
            const auto key = gram(text, i);
            if (last[key] == id) continue;
            last[key] = id;
            if (!doc.revision.empty()) doc.grams.push_back(key);
            postings[key].push_back(id);
            ++entries;
        }
    }

    void compact() {
        for (auto& list : postings) std::vector<Id>().swap(list);
        std::fill(last.begin(), last.end(), 0);
        entries = removed = 0;
        for (auto& [id, doc] : docs) {
            if (doc.revision.empty()) index(id, doc);
            else restorePostings(id, doc);
        }
    }

    void restorePostings(Id id, const snapshot::Document& doc) {
        for (auto key : doc.grams) postings[key].push_back(id);
        entries += doc.grams.size();
    }

    // Short terms have no trigram, so only fall back to all documents when
    // there is no longer term to anchor the query.
    const std::vector<Id>* rarest(Text term) const {
        const std::vector<Id>* best = nullptr;
        for (std::size_t i = 0; i + 2 < term.size(); ++i) {
            const auto& list = postings[gram(term, i)];
            if (!best || list.size() < best->size()) best = &list;
        }
        return best;
    }

    template<class Visit>
    void candidates(const std::vector<Id>* list, Visit visit) const {
        if (!list) {
            for (const auto& [id, doc] : docs) visit(id, doc.body);
            return;
        }
        for (Id id : *list) {
            if (auto it = docs.find(id); it != docs.end()) visit(id, it->second.body);
        }
    }

public:
    explicit Index(std::filesystem::path dir = {}) : cache(std::move(dir)) {}

    // Remap revisions into this launch's updated_at order, preserving BM25 tie breaks.
    bool restore(Id count, std::istream& in, std::ostream& out) {
        if (!docs.empty() || count > 200000) return false;
        std::unordered_map<std::string, Id> wanted;
        for (Id i = 1; i <= count; ++i) {
            std::string revision;
            if (!std::getline(in, revision) || !snapshot::valid(revision) ||
                !wanted.emplace(revision, i).second) return false;
        }
        std::string hits(count, '0');
#ifdef _WIN32
        if (!cache.empty()) for (char shard : snapshot::shards) {
            const auto blob = snapshot::load(cache / (std::string(1, shard) + ".idx"));
            Text input = *blob;
            if (!input.starts_with("KvaliSearch1")) continue;
            input.remove_prefix(12);
            while (!input.empty()) {
                snapshot::Document doc;
                if (!snapshot::next(input, doc) || doc.revision.front() != shard) {
                    dirty.insert(shard);
                    break;
                }
                auto found = wanted.find(doc.revision);
                if (found == wanted.end() || docs.contains(found->second) ||
                    bytes + doc.body.size() > 128 * 1024 * 1024 ||
                    entries + doc.grams.size() > 24000000) {
                    dirty.insert(shard);
                    continue;
                }
                const auto id = found->second;
                hits[id - 1] = '1';
                bytes += doc.body.size();
                restorePostings(id, doc);
                docs.emplace(id, std::move(doc));
            }
        }
#endif
        out << "R " << hits << std::endl;
        return true;
    }

    void checkpoint() {
#ifdef _WIN32
        for (char shard : dirty) {
            std::string data;
            for (const auto& [id, doc] : docs) {
                if (doc.revision.empty() || doc.revision.front() != shard) continue;
                if (data.empty()) data = "KvaliSearch1";
                snapshot::append(data, doc);
                if (data.size() > snapshot::maxShard) break;
            }
            snapshot::save(cache / (std::string(1, shard) + ".idx"), data);
        }
        dirty.clear();
#endif
    }

    // IDs are allocated once per revision. Old postings can never match a new revision.
    bool add(Id id, std::string body, std::string revision) {
        if (!id || docs.contains(id)) return false;
        bytes += body.size();
        if (cache.empty()) revision.clear();
        if (!revision.empty()) {
            if (!snapshot::valid(revision)) return false;
            dirty.insert(revision.front());
        }
        auto& doc = docs[id];
        doc.body = std::move(body);
        doc.revision = std::move(revision);
        kvali::perf::Timer timer{kvali::perf::Index};
        index(id, doc);
        return entries <= 24000000 && bytes <= 128 * 1024 * 1024;
    }

    void erase(Id id) {
        auto it = docs.find(id);
        if (it == docs.end()) return;
        bytes -= it->second.body.size();
        if (!it->second.revision.empty()) dirty.insert(it->second.revision.front());
        docs.erase(it);
        ++removed;
    }

    void search(const std::string& query, std::ostream& out,
                const std::unordered_map<Id, std::string>* ids = nullptr) {
        kvali::perf::Timer timer{kvali::perf::Search};
        if (removed > docs.size() / 4) compact();
        struct Term { std::string word; const std::vector<Id>* list; double idf = 0; };
        std::vector<Term> terms;
        const std::vector<Id>* anchor = nullptr;
        std::istringstream input(query);
        for (std::string word; input >> word;) {
            const auto* list = rarest(word);
            if (list && (!anchor || list->size() < anchor->size())) anchor = list;
            terms.push_back({std::move(word), list});
        }

        struct Hit { Id id; Text body; double score = 0; bool phrase = false; };
        std::vector<Hit> ranked;
        if (!terms.empty()) candidates(anchor, [&](Id id, Text body) {
            for (const auto& term : terms)
                if (body.find(term.word) == Text::npos) return;
            ranked.push_back({id, body});
        });

#ifdef KVALI_CORE
        if (ranked.empty() && terms.size() == 1) {
            auto expanded = segmentedQuery(query);
            if (!expanded.empty()) return search(expanded, out, ids);
        }
#endif
        const auto limit = std::min<std::size_t>(12, ranked.size());
        if (ranked.size() > 1) {
            const double avg = static_cast<double>(bytes) / docs.size();
            // BM25 needs corpus-wide document frequencies, even after AND filtering.
            for (auto& [word, list, idf] : terms) {
                std::size_t df = 0;
                if (terms.size() == 1) df = ranked.size();
                else candidates(list, [&](Id, Text body) {
                    if (body.find(word) != Text::npos) ++df;
                });
                idf = std::log((docs.size() + 1.0) / (df + 0.5));
            }
            // Disjoint hits, identical per-document summation order and tie breaks.
            kvali::parallelRanges(ranked.size(), 256, [&](std::size_t begin, std::size_t end) {
                for (auto i = begin; i < end; ++i) {
                    auto& hit = ranked[i];
                    hit.phrase = terms.size() == 1 || hit.body.find(query) != Text::npos;
                    const double norm = 0.25 + 0.75 * hit.body.size() / avg;
                    for (const auto& term : terms) {
                        double tf = 0;
                        for (auto pos = hit.body.find(term.word); pos != Text::npos;
                             pos = hit.body.find(term.word, pos + term.word.size())) ++tf;
                        hit.score += term.idf * (2.2 * tf) / (tf + 1.2 * norm);
                    }
                }
            });
            std::partial_sort(ranked.begin(), ranked.begin() + limit, ranked.end(),
                [](const Hit& a, const Hit& b) {
                    if (a.phrase != b.phrase) return a.phrase;
                    if (a.score != b.score) return a.score > b.score;
                    return a.id < b.id;
                });
        }
        out << "OK";
        for (std::size_t i = 0; i < limit; ++i) {
            const auto id = ranked[i].id;
            if (ids) out << ' ' << ids->at(id);
            else out << ' ' << id;
        }
        out << std::endl;
    }
};

// A session owns the UUID mapping and revision cursor. Document IDs are never
// reused within a snapshot, so obsolete postings cannot refer to a replacement.
class IncrementalIndex {
    struct Entry { Id key; std::string revision; };
    std::unordered_map<std::string, Entry> notes;
    std::unordered_map<Id, std::string> ids;
    std::int64_t version = -1;
    Id serial = 0;
public:
    bool sync(std::istream& header, std::istream& in, std::ostream& out, Index& index) {
        std::int64_t base, next;
        Id count;
        if (!(header >> base >> next >> count) || base != version || next < 0 ||
            next <= base || count > 200000 || (base >= 0 && count > next - base)) return false;
        std::vector<std::string> names(count);
        std::unordered_set<std::string> unique;
        std::string revisions;
        std::string requested(count, '0');
        for (Id i = 0; i < count; ++i) {
            std::string line;
            if (!std::getline(in, line) || line.size() < 38 || line[36] != ' ') return false;
            auto& name = names[i];
            name = line.substr(0, 36);
            if (name.find_first_not_of("0123456789abcdef-") != Text::npos ||
                !unique.insert(name).second) return false;
            auto revision = line.substr(37);
            if (base == -1) {
                if (!snapshot::valid(revision)) return false;
                revisions += revision + "\n";
            }
            auto old = notes.find(name);
            if (old != notes.end()) {
                if (old->second.revision == revision) continue;
                index.erase(old->second.key);
                ids.erase(old->second.key);
                notes.erase(old);
            }
            if (revision == "-") continue;
            if (!snapshot::valid(revision) || !++serial) return false;
            notes.emplace(name, Entry{serial, std::move(revision)});
            ids.emplace(serial, name);
            requested[i] = '1';
        }
        if (base == -1) {
            std::istringstream input(std::move(revisions));
            std::ostringstream response;
            if (!index.restore(count, input, response)) return false;
            const auto hits = response.str();
            for (Id i = 0; i < count; ++i) if (hits[i + 2] == '1') requested[i] = '0';
        }
        out << "M " << requested << std::endl;
        // No query or checkpoint is accepted until every requested body is loaded.
        for (Id i = 0; i < count; ++i) {
            if (requested[i] != '1') continue;
            std::size_t size;
            char op;
            if (!(in >> op >> size) || op != 'A' || size > 16 * 1024 * 1024 || in.get() != '\n') return false;
            std::string body(size, '\0');
            const auto& entry = notes.at(names[i]);
            if (!in.read(body.data(), size) || !index.add(entry.key, std::move(body), entry.revision)) return false;
        }
        version = next;
        return true;
    }

    bool query(std::istream& header, std::ostream& out, Index& index) const {
        std::int64_t expected;
        std::string text;
        if (!(header >> expected) || expected < 0 || expected != version ||
            header.get() != ' ' || !std::getline(header, text)) return false;
        index.search(text, out, &ids);
        index.checkpoint();
        return true;
    }
};

// Candidates are in lexical order followed by semantic-only hits. A zero rank
// means absent. Stable ties retain lexical priority and the original link.
void fusionService(std::istream& in, std::ostream& out) {
    unsigned count;
    if (!(in >> count) || count > 84) return;
    struct Hit { unsigned id; bool exact; double score; };
    std::vector<Hit> hits;
    auto contribution = [](unsigned rank) { return rank ? 1.0 / (60 + rank) : 0.0; };
    for (unsigned id = 0; id < count; ++id) {
        unsigned lexical, semantic, exact;
        if (!(in >> lexical >> semantic >> exact) || lexical > 20 || semantic > 64 ||
            exact > 1 || !(lexical || semantic)) return;
        hits.push_back({id, exact != 0, contribution(lexical) + contribution(semantic)});
    }
    std::stable_sort(hits.begin(), hits.end(), [](const Hit& a, const Hit& b) {
        if (a.exact != b.exact) return a.exact;
        return a.score > b.score;
    });
    out << "R";
    for (const auto& hit : hits) out << ' ' << hit.id;
    out << std::endl;
}

int searchService(std::istream& in, std::ostream& out, const std::filesystem::path& cache) {
    Index index(cache);
    IncrementalIndex managed;
    bool legacy = false, active = false;
    for (std::string line; std::getline(in, line);) {
        if (line.starts_with("M ") || line.starts_with("V ")) {
            active = true;
            std::istringstream command(line.substr(2));
            if (legacy || !(line.front() == 'M' ? managed.sync(command, in, out, index)
                                               : managed.query(command, out, index))) return 1;
            continue;
        }
        if (active) return 1;
        legacy = true;
        if (line.starts_with("Q ")) {
            index.search(line.substr(2), out);
            index.checkpoint();
            continue;
        }
        std::istringstream header(line);
        char op;
        Id id;
        if (!(header >> op >> id)) return 1;
        if (op == 'R') {
            if (!index.restore(id, in, out)) return 1;
        } else if (op == 'D') index.erase(id);
        else {
            std::size_t size;
            if (op != 'P' || !(header >> size) || size > 16 * 1024 * 1024) return 1;
            std::string body(size, '\0');
            std::string revision;
            header >> revision;
            if (!in.read(body.data(), size) || !index.add(id, std::move(body), std::move(revision))) return 1;
        }
    }
    return 0;
}
#ifndef KVALI_CORE
#ifdef _WIN32
int wmain(int argc, wchar_t** argv) {
    std::filesystem::path cache(argc == 2 ? argv[1] : L"");
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#else
int main() {
    std::filesystem::path cache;
#endif
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    return searchService(std::cin, std::cout, cache);
}
#endif
