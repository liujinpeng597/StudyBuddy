#include "../core/performance.h"
#include "../search/snapshot.h"
#include <unordered_map>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <iostream>
#include <queue>
#include <random>
#include <vector>

namespace {
using Vector = std::vector<float>;
using Hit = std::pair<float, int>;
using Hits = std::vector<Hit>;

// Unit vectors: lower distance is better. Accumulate four independent lanes.
float distance(const Vector& a, const Vector& b) {
    float s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    size_t i = 0;
    for (; i + 3 < a.size(); i += 4) {
        s0 += a[i] * b[i];
        s1 += a[i+1] * b[i+1];
        s2 += a[i+2] * b[i+2];
        s3 += a[i+3] * b[i+3];
    }
    for (; i < a.size(); ++i) s0 += a[i] * b[i];
    return 1.f - ((s0 + s1) + (s2 + s3));
}

class Hnsw {
    static constexpr size_t M = 16;
    struct Node {
        Vector value;
        std::vector<std::vector<int>> links;
        uint32_t visited = 0;
        std::string key;
        int slot = -1;
    };
    std::vector<Node> nodes;
    std::mt19937 random{0x4b56414c};
    int entry = -1, top = -1;
    uint32_t generation = 0;

    int greedy(const Vector& q, int start, int level) const {
        Hit best{distance(q, nodes[start].value), start};
        for (;;) {
            int prev = best.second;
            for (int id : nodes[prev].links[level])
                best = std::min(best, Hit{distance(q, nodes[id].value), id});
            if (best.second == prev) return prev;
        }
    }

    Hits layer(const Vector& q, int start, int level, size_t ef, bool liveOnly = false) {
        if (!++generation) {
            for (auto& node : nodes) node.visited = 0;
            ++generation;
        }
        std::priority_queue<Hit, Hits, std::greater<Hit>> frontier;
        std::priority_queue<Hit> best;
        auto visit = [&](int id) {
            if (nodes[id].visited == generation) return;
            nodes[id].visited = generation;
            Hit hit{distance(q, nodes[id].value), id};
            if (best.size() == ef && hit >= best.top()) return;
            frontier.push(hit);
            if (liveOnly && nodes[id].slot < 0) return;
            best.push(hit);
            if (best.size() > ef) best.pop();
        };
        visit(start);
        while (!frontier.empty()) {
            auto hit = frontier.top();
            if (best.size() == ef && hit > best.top()) break;
            frontier.pop();
            for (int id : nodes[hit.second].links[level]) visit(id);
        }
        Hits hits(best.size());
        while (!best.empty()) {
            hits[best.size() - 1] = best.top();
            best.pop();
        }
        return hits;
    }

    // Diversify the nearest links so a dense cluster does not crowd out bridges.
    std::vector<int> select(const Hits& sorted, size_t limit) const {
        std::vector<int> links, spare;
        for (auto [d, id] : sorted) {
            const bool covered = std::any_of(links.begin(), links.end(), [&](int other) {
                return distance(nodes[id].value, nodes[other].value) < d;
            });
            (covered ? spare : links).push_back(id);
            if (links.size() == limit) break;
        }
        for (int id : spare) {
            if (links.size() == limit) break;
            links.push_back(id);
        }
        return links;
    }

public:
    size_t size() const { return nodes.size(); }

        static constexpr size_t cacheLimit = 96 * 1024 * 1024;

    void save(const std::filesystem::path& file, unsigned dim) const {
        std::string data = "KVH1";
        auto number = [&](uint32_t n) { data.append(reinterpret_cast<const char*>(&n), 4); };
        number(dim);
        number(uint32_t(nodes.size()));
        for (const auto& n : nodes) {
            data += n.key;
            data.append(reinterpret_cast<const char*>(n.value.data()), dim * 4);
            number(uint32_t(n.links.size()));
            for (const auto& links : n.links) {
                number(uint32_t(links.size()));
                for (int id : links) number(id);
            }
        }
        if (data.size() <= cacheLimit) snapshot::save(file, data, cacheLimit);
    }

    bool load(std::string_view data, unsigned dim) {
        if (!data.starts_with("KVH1")) return false;
        data.remove_prefix(4);
        auto read = [&](void* dest, size_t bytes) {
            if (data.size() < bytes) return false;
            std::memcpy(dest, data.data(), bytes);
            data.remove_prefix(bytes);
            return true;
        };
        unsigned width, count;
        if (!read(&width,4) || width != dim || !read(&count,4) ||
            count > 50000 || count * dim > 16777216) return false;
        nodes.resize(count);
        for (unsigned i = 0; i < count; ++i) {
            auto& n = nodes[i];
            n.key.resize(64);
            n.value.resize(dim);
            unsigned levels;
            if (!read(n.key.data(),64) || n.key.find_first_not_of(snapshot::shards) != n.key.npos ||
                !read(n.value.data(),dim*4) || !read(&levels,4) || !levels || levels > 13) return false;
            double norm = 0;
            for (double x : n.value) norm += x*x;
            if (!std::isfinite(norm) || std::abs(norm-1) > 0.001) return false;
            if (int(levels)-1 > top) {
                top = int(levels)-1;
                entry = int(i);
            }
            n.links.resize(levels);
            for (auto& links : n.links) {
                unsigned degree;
                if (!read(&degree,4) || degree > M*2) return false;
                links.resize(degree);
                if (degree && !read(links.data(),degree*4)) return false;
            }
        }
        for (const auto& n : nodes)
            for (size_t l = 0; l < n.links.size(); ++l)
                for (int id : n.links[l])
                    if (id < 0 || size_t(id) >= nodes.size() || nodes[id].links.size() <= l) return false;
        random.discard(count);
        return data.empty();
    }

    int slot(int id) const { return nodes[id].slot; }

    // Deleted nodes remain routing bridges until compaction, never search results.
    bool reconcile(const std::unordered_map<std::string,int>& keys, std::string& mask, unsigned dim) {
        size_t dead = 0;
        for (auto& n : nodes) {
            auto found = keys.find(n.key);
            n.slot = found == keys.end() ? -1 : found->second;
            if (n.slot < 0) ++dead;
            else mask[n.slot] = '0';
        }
        const auto total = nodes.size() + std::count(mask.begin(), mask.end(), '1');
        if (!dead || (dead < nodes.size() && (dead < 32 || dead*4 < nodes.size()) &&
                      total <= 50000 && total*dim <= 16777216)) return false;
        Hnsw clean;
        for (auto& n : nodes)
            if (n.slot >= 0) clean.add(std::move(n.value), std::move(n.key), n.slot);
        *this = std::move(clean);
        return true;
    }

    void add(Vector value, std::string key = {}, int slot = -1) {
        int height = 0;
        while (height < 12 && random() % M == 0) ++height;
        const int id = static_cast<int>(nodes.size());
        nodes.push_back({std::move(value), {}, 0, std::move(key), slot < 0 ? id : slot});
        nodes.back().links.resize(height + 1);
        const auto& q = nodes.back().value;
        int cursor = entry;
        for (int l = top; l > height; --l) cursor = greedy(q, cursor, l);
        for (int l = std::min(top, height); l >= 0; --l) {
            auto hits = layer(q, cursor, l, 96);
            cursor = hits.front().second;
            auto& links = nodes.back().links[l];
            links = select(hits, M);
            for (int other : links) {
                auto& reverse = nodes[other].links[l];
                reverse.push_back(id);
                const size_t limit = l ? M : M * 2;
                if (reverse.size() <= limit) continue;
                Hits candidates;
                for (int n : reverse)
                    candidates.emplace_back(distance(nodes[other].value, nodes[n].value), n);
                std::sort(candidates.begin(), candidates.end());
                reverse = select(candidates, limit);
            }
        }
        if (height > top) {
            top = height;
            entry = id;
        }
    }

    Hits nearest(const Vector& q) {
        kvali::perf::Timer timer{kvali::perf::Vector};
        Hits hits;
        if (nodes.size() <= 256) {
            for (size_t i = 0; i < nodes.size(); ++i)
                if (nodes[i].slot >= 0) hits.emplace_back(distance(q, nodes[i].value), static_cast<int>(i));
            std::sort(hits.begin(), hits.end());
        } else {
            int cursor = entry;
            for (int l = top; l > 0; --l) cursor = greedy(q, cursor, l);
            hits = layer(q, cursor, 0, 160, true);
        }
        if (hits.size() > 64) hits.resize(64);
        return hits;
    }
};

bool readVector(std::istream& in, Vector& v) {
    if (!in.read(reinterpret_cast<char*>(v.data()), v.size() * sizeof(float))) return false;
    double norm = 0;
    for (double x : v) norm += x*x;
    if (!std::isfinite(norm) || norm <= 0) return false;
    norm = std::sqrt(norm);
    for (auto& x : v) x = static_cast<float>(x / norm);
    return true;
}
} // namespace

// Windows x64 little-endian float32. Each authenticated session owns one index.
void vectorService(std::istream& in, std::ostream& out, const std::filesystem::path& cache) {
    Hnsw index;
    unsigned dim;
    if (!(in >> dim) || !dim || dim > 8192 || in.get() != '\n') return;
    const auto file = cache / "graph.idx";
    bool managed = false, legacy = false;
    char op;
    while (out && in >> op) {
        if (op == 'M' && !legacy) {
            unsigned count;
            if (!(in >> count) || in.get() != '\n' || count > 50000 || count*dim > 16777216) return;
            std::vector<std::string> names(count);
            std::unordered_map<std::string,int> keys;
            for (unsigned i = 0; i < count; ++i) {
                auto& key = names[i];
                if (!std::getline(in,key) || key.size() != 64 ||
                    key.find_first_not_of(snapshot::shards) != key.npos || !keys.emplace(key,i).second) return;
            }
            if (!managed && !cache.empty() && !index.load(*snapshot::load(file,Hnsw::cacheLimit),dim))
                index = Hnsw{};
            managed = true;
            std::string mask(count,'1');
            bool dirty = index.reconcile(keys,mask,dim);
            out << "M " << mask << std::endl;
            size_t pos = 0;
            while ((pos = mask.find('1',pos)) != mask.npos) {
                std::string flags;
                if (!std::getline(in,flags) || flags.empty() || flags.size() > 128) return;
                for (char flag : flags) {
                    pos = mask.find('1',pos);
                    if (pos == mask.npos) return;
                    if (flag == '1') {
                        Vector v(dim);
                        if (!readVector(in,v)) return;
                        index.add(std::move(v),names[pos],int(pos));
                        dirty = true;
                    } else if (flag != '0') return;
                    ++pos;
                }
                out << "A" << std::endl;
            }
            std::string commit;
            if (!std::getline(in,commit) || commit != "C") return;
            if (dirty && !cache.empty()) index.save(file,dim);
            out << "C" << std::endl;
        } else if (op == 'A' && !managed) {
            legacy = true;
            unsigned count;
            if (!(in >> count) || in.get() != '\n' || !count || count > 256 ||
                index.size() + count > 50000 || (index.size() + count) * dim > 16777216) return;
            for (unsigned i = 0; i < count; ++i) {
                Vector v(dim);
                if (!readVector(in, v)) return;
                index.add(std::move(v));
            }
            out << "A " << index.size() << std::endl;
        } else if (op == 'Q' && in.get() == '\n') {
            Vector v(dim);
            if (!readVector(in, v)) return;
            out << "Q";
            for (auto hit : index.nearest(v)) out << ' ' << index.slot(hit.second);
            out << std::endl;
        } else return;
    }
}
