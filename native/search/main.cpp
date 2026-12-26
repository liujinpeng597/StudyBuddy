#include <algorithm>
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

using Id = std::uint32_t;
using Text = std::string_view;

class Index {
    // UTF-8 byte trigrams keep punctuation and work without a dictionary.
    // Hash collisions only add candidates; always verify the original text.
    static constexpr std::size_t buckets = 65536;
    std::vector<std::vector<Id>> postings{buckets};
    std::vector<Id> last = std::vector<Id>(buckets, 0);
    std::unordered_map<Id, std::string> docs;
    std::size_t bytes = 0, entries = 0, removed = 0;

    static std::uint16_t gram(Text s, std::size_t i) {
        auto p = reinterpret_cast<const unsigned char*>(s.data() + i);
        return static_cast<std::uint16_t>((p[0] * 257u + p[1]) * 263u + p[2]);
    }

    void index(Id id, Text text) {
        for (std::size_t i = 0; i + 2 < text.size(); ++i) {
            const auto key = gram(text, i);
            if (last[key] == id) continue;
            last[key] = id;
            postings[key].push_back(id);
            ++entries;
        }
    }

    void compact() {
        for (auto& list : postings) std::vector<Id>().swap(list);
        std::fill(last.begin(), last.end(), 0);
        entries = removed = 0;
        for (const auto& [id, body] : docs) index(id, body);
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
            for (const auto& [id, body] : docs) visit(id, body);
            return;
        }
        for (Id id : *list) {
            if (auto it = docs.find(id); it != docs.end()) visit(id, it->second);
        }
    }

public:
    // IDs are allocated once per revision. Old postings can never match a new revision.
    bool add(Id id, std::string body) {
        if (!id || docs.contains(id)) return false;
        bytes += body.size();
        index(id, body);
        docs.emplace(id, std::move(body));
        return entries <= 24000000 && bytes <= 128 * 1024 * 1024;
    }

    void erase(Id id) {
        auto it = docs.find(id);
        if (it == docs.end()) return;
        bytes -= it->second.size();
        docs.erase(it);
        ++removed;
    }

    void search(const std::string& query) {
        if (removed > docs.size() / 4) compact();
        struct Term { std::string word; const std::vector<Id>* list; };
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

        const auto limit = std::min<std::size_t>(12, ranked.size());
        if (ranked.size() > 1) {
            const double avg = static_cast<double>(bytes) / docs.size();
            for (auto& hit : ranked)
                hit.phrase = terms.size() == 1 || hit.body.find(query) != Text::npos;

            // BM25 needs corpus-wide document frequencies, even after AND filtering.
            for (const auto& [word, list] : terms) {
                std::size_t df = 0;
                if (terms.size() == 1) df = ranked.size();
                else candidates(list, [&](Id, Text body) {
                    if (body.find(word) != Text::npos) ++df;
                });
                const double idf = std::log((docs.size() + 1.0) / (df + 0.5));
                for (auto& hit : ranked) {
                    double tf = 0;
                    for (auto pos = hit.body.find(word); pos != Text::npos;
                         pos = hit.body.find(word, pos + word.size())) ++tf;
                    const double norm = 0.25 + 0.75 * hit.body.size() / avg;
                    hit.score += idf * (2.2 * tf) / (tf + 1.2 * norm);
                }
            }
            std::partial_sort(ranked.begin(), ranked.begin() + limit, ranked.end(),
                [](const Hit& a, const Hit& b) {
                    if (a.phrase != b.phrase) return a.phrase;
                    if (a.score != b.score) return a.score > b.score;
                    return a.id < b.id;
                });
        }
        std::cout << "OK";
        for (std::size_t i = 0; i < limit; ++i) std::cout << ' ' << ranked[i].id;
        std::cout << std::endl;
    }
};

int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    Index index;
    for (std::string line; std::getline(std::cin, line);) {
        if (line.starts_with("Q ")) {
            index.search(line.substr(2));
            continue;
        }
        std::istringstream header(line);
        char op;
        Id id;
        if (!(header >> op >> id)) return 1;
        if (op == 'D') index.erase(id);
        else {
            std::size_t size;
            if (op != 'P' || !(header >> size) || size > 16 * 1024 * 1024) return 1;
            std::string body(size, '\0');
            if (!std::cin.read(body.data(), size) || !index.add(id, std::move(body))) return 1;
        }
    }
}
