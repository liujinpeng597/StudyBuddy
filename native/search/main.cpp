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

    template<class Visit>
    void candidates(Text term, Visit visit) const {
        if (term.size() < 3) {
            for (const auto& [id, body] : docs) visit(id, body);
            return;
        }
        const auto* rarest = &postings[gram(term, 0)];
        for (std::size_t i = 1; i + 2 < term.size(); ++i) {
            const auto& list = postings[gram(term, i)];
            if (list.size() < rarest->size()) rarest = &list;
        }
        for (const Id id : *rarest) {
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
        struct Score { double value = 0; unsigned matches = 0; bool phrase = false; };
        std::unordered_map<Id, Score> scores;
        const double avg = static_cast<double>(bytes) / std::max<std::size_t>(1, docs.size());
        unsigned count = 0;
        std::istringstream input(query);
        for (std::string term; input >> term; ++count) {
            std::vector<std::pair<Id, double>> hits;
            candidates(term, [&](Id id, Text text) {
                double tf = 0;
                for (auto pos = text.find(term); pos != Text::npos; pos = text.find(term, pos + term.size())) ++tf;
                if (tf) hits.emplace_back(id, tf);
            });
            if (hits.empty()) { scores.clear(); break; }
            // BM25 with k1=1.2, b=0.75 and UTF-8 byte length as the document length.
            const double idf = std::log((docs.size() + 1.0) / (hits.size() + 0.5));
            for (const auto& [id, tf] : hits) {
                auto& score = scores[id];
                const double norm = 0.25 + 0.75 * docs.at(id).size() / avg;
                score.value += idf * (2.2 * tf) / (tf + 1.2 * norm);
                ++score.matches;
            }
        }
        std::vector<Id> ranked;
        for (auto& [id, score] : scores) {
            if (score.matches != count) continue;
            score.phrase = docs.at(id).find(query) != std::string::npos;
            ranked.push_back(id);
        }
        const auto limit = std::min<std::size_t>(12, ranked.size());
        std::partial_sort(ranked.begin(), ranked.begin() + limit, ranked.end(), [&](Id a, Id b) {
            const auto& x = scores.at(a);
            const auto& y = scores.at(b);
            if (x.phrase != y.phrase) return x.phrase;
            if (x.value != y.value) return x.value > y.value;
            return a < b;
        });
        std::cout << "OK";
        for (std::size_t i = 0; i < limit; ++i) std::cout << ' ' << ranked[i];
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
