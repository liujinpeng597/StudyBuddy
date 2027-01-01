#include <algorithm>
#include <cstdint>
#include <iostream>
#include <string>
#include <string_view>
#include <vector>

namespace {
using Lines = std::vector<std::string_view>;
Lines split(std::string_view text) {
    Lines lines;
    while (!text.empty() && lines.size() <= 30000) {
        auto end = text.find('\n');
        auto len = end == text.npos ? text.size() : end + 1;
        lines.push_back(text.substr(0,len));
        text.remove_prefix(len);
    }
    return lines;
}

// Bounded Myers trace for the preview. Storage is byte-exact even for huge rewrites.
template<class Sequence>
std::string diff(const Sequence& a, const Sequence& b) {
    const int n = int(a.size()), m = int(b.size());
    if (n + m > 30000) return {};
    constexpr int limit = 512, offset = limit + 1;
    std::vector<int> v(2 * offset + 1);
    std::vector<std::vector<int>> trace;
    for (int d = 0; d <= limit; ++d) {
        trace.push_back(v);
        for (int k = -d; k <= d; k += 2) {
            int i = offset + k;
            int x = k == -d || (k != d && v[i-1] < v[i+1]) ? v[i+1] : v[i-1]+1;
            int y = x - k;
            while (x < n && y < m && a[x] == b[y]) { ++x; ++y; }
            v[i] = x;
            if (x != n || y != m) continue;
            std::string ops;
            for (int t = d; t >= 0; --t) {
                const auto& prev = trace[t];
                int delta = x - y, pos = offset + delta;
                bool add = delta == -t || (delta != t && prev[pos-1] < prev[pos+1]);
                int px = prev[pos + (add ? 1 : -1)];
                int py = px - delta - (add ? 1 : -1);
                while (x > px && y > py) { ops += '='; --x; --y; }
                if (t) { ops += add ? '+' : '-'; x = px; y = py; }
            }
            std::reverse(ops.begin(), ops.end());
            return ops;
        }
    }
    return {};
}

// A is the old middle, B the new one. Each record stores the literal
// preceding a shared run, then borrows that run from B. Tail bytes are literal.
std::string encode(std::string_view a, std::string_view b) {
    if (a.size() < 32 || b.size() < 17) return {};
    const auto linesA = split(a), linesB = split(b);
    const bool bytes = linesA.size() == 1 && linesB.size() == 1;
    const auto ops = bytes ? diff(a, b) : diff(linesA, linesB);
    if (ops.empty()) return {};
    std::string patch(4, '\0');
    uint32_t count = 0, x = 0, y = 0, literal = 0, run = 0;
    size_t i = 0, j = 0;
    auto flush = [&] {
        if (run > 12) {
            const uint32_t fields[] = {x - run - literal, y - run, run};
            patch.append(reinterpret_cast<const char*>(fields), sizeof fields);
            patch.append(a.substr(literal, fields[0]));
            literal = x;
            ++count;
        }
        run = 0;
    };
    for (char op : ops) {
        if (op != '=') flush();
        if (op != '+') {
            const auto length = bytes ? 1u : static_cast<uint32_t>(linesA[i++].size());
            x += length;
            if (op == '=') run += length;
        }
        if (op != '-') y += bytes ? 1u : static_cast<uint32_t>(linesB[j++].size());
    }
    flush();
    if (!count || patch.size() >= literal) return {};
    patch.append(a.substr(literal));
    patch.replace(0, 4, reinterpret_cast<const char*>(&count), 4);
    return patch;
}
}

void historyService(std::istream& in, std::ostream& out) {
    char mode;
    unsigned n, m;
    if (!(in >> mode >> n >> m) || in.get() != '\n' || n > 5242880 || m > 5242880) return;
    std::string a(n,0), b(m,0);
    if (!in.read(a.data(), n) || !in.read(b.data(), m)) return;
    if (mode == 'D') out << diff(split(a), split(b)) << '\n';
    if (mode == 'P' || mode == 'M') {
        unsigned left = 0, right = 0;
        while (left < std::min(n,m) && a[left] == b[left]) ++left;
        while (right < std::min(n,m)-left && a[n-right-1] == b[m-right-1]) ++right;
        if (mode == 'M') {
            const auto patch = encode(std::string_view(a).substr(left, n-left-right),
                                      std::string_view(b).substr(left, m-left-right));
            const uint32_t header[] = {left, right, static_cast<uint32_t>(patch.size())};
            out.write(reinterpret_cast<const char*>(header), sizeof header);
            out.write(patch.data(), patch.size());
            return;
        }
        out << left << ' ' << right << '\n';
    }
}
