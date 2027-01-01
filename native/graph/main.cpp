#include "../core/performance.h"
#include "../scheduler/scheduler.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <numbers>
#include <unordered_map>
#include <vector>

struct Point {
    double x, y;
};
struct Node {
    Point p;
    double width;
    bool hinted;
};
struct Edge {
    int a, b;
};
using Points = std::vector<Point>;

double sq(double x) {
    return x * x;
}
double distance(Point a, Point b) {
    return std::sqrt(sq(a.x - b.x) + sq(a.y - b.y));
}
double side(Point a, Point b, Point c) {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

double clearance(Point p, Point a, Point b) {
    const double x = b.x - a.x, y = b.y - a.y, length = sq(x) + sq(y);
    if (!length)
        return 0;
    const double t = ((p.x - a.x) * x + (p.y - a.y) * y) / length;
    if (t <= 0 || t >= 1)
        return 0;
    return 3 * sq(std::max(0., 66 - std::sqrt(sq(p.x - a.x - t * x) + sq(p.y - a.y - t * y))));
}

// A move changes only incident edges. Build the two edge sets once per vertex.
struct Move {
    int i;
    std::vector<int> peers;
    std::vector<Edge> fixed;
    bool linked[24]{};

    double score(Point p, const Points &pts, const Node &seed) const {
        double cost = seed.hinted ? 0.45 * (sq(p.x - seed.p.x) + sq(p.y - seed.p.y)) : 0;
        for (int j = 0; j < int(pts.size()); ++j) {
            if (i == j)
                continue;
            const double d = distance(p, pts[j]);
            cost += 4 * sq(std::max(0., 160 - d));
            if (!linked[j])
                cost += 0.85 * sq(std::max(0., 198 - d));
        }
        for (auto [a, b] : fixed)
            cost += clearance(p, pts[a], pts[b]);
        for (int j : peers) {
            const auto q = pts[j];
            cost += sq(distance(p, q) - 165);
            for (int k = 0; k < int(pts.size()); ++k)
                if (k != i && k != j)
                    cost += clearance(pts[k], p, q);
            for (auto [a, b] : fixed) {
                if (a == j || b == j)
                    continue;
                const auto u = pts[a], v = pts[b];
                if (side(p, q, u) * side(p, q, v) < 0 && side(u, v, p) * side(u, v, q) < 0)
                    cost += 85000;
            }
        }
        return cost;
    }
};

void relax(std::vector<Node> &nodes, const std::vector<int> &ids, int root,
           const std::vector<Edge> &edges) {
    Points seed;
    std::vector<Move> moves;
    for (int id : ids) {
        const int i = int(seed.size());
        seed.push_back(nodes[id].p);
        if (i == root)
            continue;
        auto &move = moves.emplace_back();
        move.i = i;
        for (auto [a, b] : edges) {
            if (a != i && b != i)
                move.fixed.push_back({a, b});
            else {
                const int peer = a == i ? b : a;
                move.peers.push_back(peer);
                move.linked[peer] = true;
            }
        }
    }
    Point directions[12];
    for (int j = 0; j < 12; ++j) {
        const double angle = j * std::numbers::pi / 6;
        directions[j] = {std::cos(angle), std::sin(angle)};
    }
    auto optimize = [&](Points &pts) {
        pts = seed;
        for (int step : {300, 220, 160, 120, 90, 64, 45, 32, 22, 15, 10, 7, 4, 2}) {
            for (const auto &m : moves) {
                const Point p = pts[m.i];
                const auto &hint = nodes[ids[m.i]];
                double best = m.score(p, pts, hint);
                for (auto d : directions) {
                    Point q{p.x + step * d.x, p.y + step * d.y};
                    const double cost = m.score(q, pts, hint);
                    if (cost < best) {
                        best = cost;
                        pts[m.i] = q;
                    }
                }
            }
        }
        double cost = 0;
        for (const auto &m : moves)
            cost += m.score(pts[m.i], pts, nodes[ids[m.i]]);
        return cost;
    };
    Points result;
    const double cost = optimize(result);
    if (cost >= 85000) {
        std::reverse(moves.begin(), moves.end());
        Points other;
        if (optimize(other) < cost)
            result.swap(other);
    }
    for (size_t i = 0; i < ids.size(); ++i)
        nodes[ids[i]].p = result[i];
}

// Preserve renderer traversal order, including the order of coincident points.
void separate(std::vector<Node> &nodes) {
    auto key = [](int x, int y) { return (std::uint64_t(std::uint32_t(x)) << 32) | std::uint32_t(y); };
    auto cell = [](double x) { return int(std::floor(x / 180)); };
    std::unordered_map<std::uint64_t, std::vector<Node *>> grid;
    grid.reserve(nodes.size());
    for (int pass = 0; pass < 24; ++pass) {
        grid.clear();
        bool changed = false;
        for (auto &node : nodes) {
            auto &a = node.p;
            const int gx = cell(a.x), gy = cell(a.y);
            for (int x = gx - 1; x <= gx + 1; ++x)
                for (int y = gy - 1; y <= gy + 1; ++y) {
                    const auto it = grid.find(key(x, y));
                    if (it == grid.end())
                        continue;
                    int slot = 0;
                    for (Node *other : it->second) {
                        ++slot;
                        auto &b = other->p;
                        auto push = [&](double dx, double dy) {
                            a.x += dx;
                            a.y += dy;
                            b.x -= dx;
                            b.y -= dy;
                            changed = true;
                        };
                        if (pass < 12) {
                            const double r = distance(a, b);
                            if (r > 0 && r < 155) {
                                const double gain = 13 * sq(1 - r / 155) / r;
                                push((a.x - b.x) * gain / 2, (a.y - b.y) * gain / 2);
                            }
                        }
                        const double width = std::max(78., (node.width + other->width) / 2 + 24);
                        const double dx = (a.x - b.x) / width, dy = (a.y - b.y) / 78;
                        const double d = std::hypot(dx, dy);
                        if (d >= 0.999)
                            continue;
                        const double angle = d ? std::atan2(dy, dx) : (slot + pass) * 2.4;
                        push(std::cos(angle) * (1 - d) * width / 2, std::sin(angle) * (1 - d) * 78 / 2);
                    }
                }
            grid[key(cell(a.x), cell(a.y))].push_back(&node);
        }
        if (!changed)
            break;
    }
}

int graphService(std::istream& in, std::ostream& out) {
    int count, branches;
    if (!(in >> count >> branches) || count < 1 || count > 50000 || branches < 0 ||
        branches > count)
        return 1;
    std::vector<Node> nodes(count);
    for (auto &[p, width, hint] : nodes)
        if (!(in >> p.x >> p.y >> width >> hint) ||
            !(std::abs(p.x) <= 1e9 && std::abs(p.y) <= 1e9 && width >= 0 && width <= 143))
            return 1;
    struct Branch { std::vector<int> ids; std::vector<Edge> edges; int root; };
    std::vector<Branch> groups;
    int budget = 3200;
    std::vector<bool> seen(count);
    while (branches--) {
        int n, m, root;
        if (!(in >> n >> m >> root) || n < 1 || n > 24 || m < 1 || m > 40 || root < 0 ||
            root >= n || (budget -= m * m) < 0)
            return 1;
        std::vector<int> ids(n);
        for (int &id : ids) {
            if (!(in >> id) || id < 0 || id >= count || seen[id])
                return 1;
            seen[id] = true;
        }
        std::vector<Edge> edges(m);
        for (auto &[a, b] : edges)
            if (!(in >> a >> b) || a < 0 || b < 0 || a >= n || b >= n || a == b)
                return 1;
        groups.push_back({std::move(ids), std::move(edges), root});
    }
    kvali::perf::Timer timer{kvali::perf::Layout};
    // Validation above guarantees that no node belongs to two groups.
    const auto layout = [&](std::size_t begin, std::size_t end) {
        for (auto i = begin; i < end; ++i) {
            const auto& group = groups[i];
            relax(nodes, group.ids, group.root, group.edges);
        }
    };
    if (budget > 3100) layout(0, groups.size());
    else kvali::parallelRanges(groups.size(), 1, layout);
    separate(nodes);
    out << std::setprecision(17);
    for (const auto &node : nodes)
        out << node.p.x << ' ' << node.p.y << '\n';
    return 0;
}
#ifndef KVALI_CORE
int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    return graphService(std::cin, std::cout);
}
#endif
