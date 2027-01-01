#include "../core/performance.h"
#include "../scheduler/scheduler.h"
#ifdef KVALI_CORE
#include "../search/snapshot.h"
#endif
#include <algorithm>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <limits>
#include <unordered_map>
#include <unordered_set>
#include <vector>

struct Term { int id; double weight; bool title; bool operator==(const Term&) const = default; };
struct Posting { int doc; double weight; bool title; bool operator==(const Posting&) const = default; };
struct Document { int order; std::vector<Term> terms; std::unordered_set<int> blocked; bool operator==(const Document&) const = default; };
struct Match { int source, target; double score = 0; int count = 0; bool title = false; };

using Postings = std::unordered_map<int, std::vector<Posting>>;
struct Snapshot {
    std::vector<Document> docs;
    Postings postings;
    std::vector<std::vector<Match>> rows;
    size_t cost = 0;
};
struct Cache {
    std::unordered_map<unsigned long long, Snapshot> groups;
    size_t cost = 0;
};

#ifdef KVALI_CORE
#include "index.h"
#endif

// I: incremental G. Scope selects a snapshot, never establishes equality.
// G: sibling topics in one outline/folder. N: note 0 against SQL candidates.
// IDs are request-local integers. Never retain vocabulary or notes between requests.
static bool rank(char mode, std::istream& in, std::ostream& out, Cache& cache) {
    unsigned long long scope = 0;
    const bool incremental = mode == 'I';
    if (incremental && !(in >> scope)) return false;
    if (incremental) mode = 'G';
    const bool graph = mode == 'G';
    int n, blocked;
    if ((!graph && mode != 'N') || !(in >> n >> blocked) || n < 2 ||
        n > (graph ? 20000 : 33) || blocked < 0 || blocked > 100000) return false;
    std::vector<Document> docs(n);
    Postings postings;
    size_t cost = n + 2 * blocked;
    for (int i = 0; i < n; ++i) {
        auto& doc = docs[i];
        int count;
        if (!(in >> doc.order >> count) || count < 0 || count > 48) return false;
        cost += count;
        for (int j = 0; j < count; ++j) {
            Term t{};
            if (!(in >> t.id >> t.weight >> t.title) ||
                !std::isfinite(t.weight) || t.weight < 0 || t.weight > 1) return false;
            doc.terms.push_back(t);
            if (!graph && i == 0) continue;
            auto& bucket = postings[t.id];
            if (bucket.size() <= 32) bucket.push_back({i, t.weight, t.title});
        }
    }
    for (int i = 0; i < blocked; ++i) {
        int a, b;
        if (!(in >> a >> b) || a < 0 || b < 0 || a >= n || b >= n) return false;
        docs[a].blocked.insert(b);
        docs[b].blocked.insert(a);
    }

    kvali::perf::Timer timer{kvali::perf::Relations};
    const auto& lookup = postings;
    const auto& input = docs;
    const int sources = graph ? n : 1;
    std::vector<std::vector<Match>> rows(sources);
    std::vector<char> reused(sources);
    Snapshot prior;
    if (incremental) {
        if (auto entry = cache.groups.find(scope); entry != cache.groups.end()) {
            prior = std::move(entry->second);
            cache.cost -= prior.cost;
            cache.groups.erase(entry);
        }
#ifdef KVALI_CORE
        else prior = relationIndex::load(scope);
#endif
    }
    if (!prior.docs.empty()) {
        // A row depends on its own filters and every posting for its terms.
        // Compare both sides of the common-term cutoff, including order changes.
        std::unordered_set<int> changed;
        for (const auto& [id, bucket] : postings) {
            const auto old = prior.postings.find(id);
            if (old == prior.postings.end() || old->second != bucket ||
                std::any_of(bucket.begin(), bucket.end(), [&](const Posting& p) {
                    return docs[p.doc].order != prior.docs[p.doc].order;
                })) changed.insert(id);
        }
        for (size_t i = 0; i < std::min(rows.size(), prior.rows.size()); ++i) {
            if (docs[i] != prior.docs[i] || std::any_of(docs[i].terms.begin(), docs[i].terms.end(),
                [&](const Term& t) { return changed.contains(t.id); })) continue;
            reused[i] = 1;
            rows[i] = std::move(prior.rows[i]);
        }
    }
    std::atomic_size_t total{0};
    kvali::parallelRanges(sources, 128, [&](std::size_t begin, std::size_t end) {
        std::vector<int> slots(n, -1);
        std::vector<Match> matches;
        for (int i = static_cast<int>(begin); i < static_cast<int>(end); ++i) {
            auto& output = rows[i];
            if (!reused[i]) {
                matches.clear();
                for (const auto& t : input[i].terms) {
                    const auto found = lookup.find(t.id);
                    if (found == lookup.end() || found->second.size() > 32) continue;
                    for (const auto& p : found->second) {
                        if (graph && (input[i].order >= input[p.doc].order || input[i].blocked.contains(p.doc))) continue;
                        auto& slot = slots[p.doc];
                        if (slot == -1) {
                            slot = static_cast<int>(matches.size());
                            matches.push_back({i, p.doc});
                        }
                        auto& m = matches[slot];
                        m.score += t.weight * p.weight;
                        ++m.count;
                        m.title |= t.title && p.title;
                    }
                }
                for (const auto& m : matches) {
                    slots[m.target] = -1;
                    if (graph ? (m.score >= 0.1 && (m.count >= 2 || m.title || m.score >= 0.23))
                              : (m.score >= 0.09 && m.count >= 2)) {
                        output.push_back(m);
                    }
                }
            }
            if (!output.empty() && total.fetch_add(output.size()) + output.size() > 500000) return;
        }
    });
    if (total > 500000) return false;
    // Merge in source order, independent of worker completion order.
    std::vector<Match> ranked;
    ranked.reserve(total.load());
    for (const auto& row : rows) ranked.insert(ranked.end(), row.begin(), row.end());
    // Stable order matters for equally weighted topics competing for the final edge.
    std::stable_sort(ranked.begin(), ranked.end(), [&](const Match& a, const Match& b) {
        if (a.score != b.score) return a.score > b.score;
        return !graph && docs[a.target].order < docs[b.target].order;
    });
    std::vector<int> degree(n);
    if (incremental) out << std::count(reused.begin(), reused.end(), 1) << ' ';
    out << '[';
    int emitted = 0;
    for (const auto& m : ranked) {
        if (graph && (degree[m.source] >= 2 || degree[m.target] >= 2)) continue;
        ++degree[m.source];
        ++degree[m.target];
        if (emitted++) out << ',';
        out << '[' << m.source << ',' << m.target << ',' << m.score << ",[";
        bool first = true;
        for (const auto& t : docs[m.source].terms) {
            const auto& bucket = postings[t.id];
            if (bucket.size() > 32) continue;
            for (const auto& p : bucket) {
                if (p.doc != m.target) continue;
                if (!first) out << ',';
                first = false;
                out << '[' << t.id << ',' << t.weight * p.weight << ']';
            }
        }
        out << "]]";
        if (!graph && emitted == 4) break;
    }
    out << "]\n";
    cost += ranked.size();
    if (incremental && cost <= 200000) {
        if (cache.groups.size() >= 512 || cache.cost + cost > 200000) cache = {};
        Snapshot next{std::move(docs), std::move(postings), std::move(rows), cost};
#ifdef KVALI_CORE
        if (prior.docs.size() != next.docs.size() || std::find(reused.begin(), reused.end(), 0) != reused.end())
            relationIndex::save(scope, next);
#endif
        cache.groups.emplace(scope, std::move(next));
        cache.cost += cost;
    }
    out.flush();
    return true;
}

int relationService(std::istream& in, std::ostream& out) {
    out << std::setprecision(std::numeric_limits<double>::max_digits10);
    Cache cache;
    char mode;
    while (in >> mode) if (!rank(mode, in, out, cache)) return 1;
    return 0;
}
#ifndef KVALI_CORE
int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    return relationService(std::cin, std::cout);
}
#endif
