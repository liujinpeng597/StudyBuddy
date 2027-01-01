#define NOMINMAX
#include <windows.h>
#include <icu.h>
#include <algorithm>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include "../scheduler/scheduler.h"

namespace {
using Text = std::u16string_view;
void require(bool ok) {
    if (!ok) throw std::runtime_error("Invalid keyword request");
}

std::u16string decode(const std::string& bytes) {
    if (bytes.empty()) return {};
    std::wstring value(bytes.size(), L'\0');
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes.data(), int(bytes.size()),
                                value.data(), int(value.size()));
    require(n > 0);
    return {value.begin(), value.begin() + n};
}

std::string encode(Text text) {
    std::wstring w(text.begin(), text.end());
    std::string bytes(w.size() * 3, '\0');
    int n = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, w.data(), int(w.size()),
                                bytes.data(), int(bytes.size()), nullptr, nullptr);
    require(n > 0);
    bytes.resize(n);
    return bytes;
}

// Load the system dictionary on demand. Missing ICU must not prevent core startup.
struct Dictionary {
    HMODULE lib = LoadLibraryExW(L"icu.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    template<class T> T symbol(const char* name) {
        require(lib != nullptr);
        auto fn = GetProcAddress(lib, name);
        require(fn != nullptr);
        return reinterpret_cast<T>(fn);
    }
    decltype(&ubrk_open) open = symbol<decltype(open)>("ubrk_open");
    decltype(&ubrk_next) next = symbol<decltype(next)>("ubrk_next");
    decltype(&ubrk_close) close = symbol<decltype(close)>("ubrk_close");
};

struct Trie {
    struct Node { std::unordered_map<char16_t, size_t> edges; bool word = false; };
    std::vector<Node> nodes{1};
    Trie() {
        for (auto word : {
            u"智能指针",u"共享指针",u"独占指针",u"弱引用",u"空指针",u"野指针",u"悬空指针",
            u"内存管理",u"内存泄漏",u"内存分配",u"内存安全",u"内存模型",u"引用计数",u"生命周期",
            u"所有权",u"作用域",u"构造函数",u"析构函数",u"虚函数",u"虚函数表",u"拷贝构造函数",
            u"移动语义",u"右值引用",u"左值引用",u"异常安全",u"深拷贝",u"浅拷贝",u"多态",
            u"线程池",u"多线程",u"线程安全",u"线程同步",u"互斥锁",u"读写锁",u"条件变量",u"原子操作",
            u"进程间通信",u"共享内存",u"操作系统",u"虚拟内存",u"计算机网络",u"网络编程",
            u"三次握手",u"四次挥手",u"拥塞控制",u"事件循环",u"视频会议",u"客户端",u"服务端",
            u"数据结构",u"哈希表",u"哈希冲突",u"红黑树",u"二叉树",u"二叉搜索树",u"时间复杂度",
            u"空间复杂度",u"动态规划",u"二分查找",u"数据库",u"事务隔离",u"隔离级别",u"索引",
            u"知识图谱",u"知识库",u"知识点",u"全文搜索",u"倒排索引",u"中文分词",u"关键词提取",
            u"人工智能",u"机器学习",u"深度学习",u"神经网络",u"自然语言处理",u"大语言模型"
        }) {
            size_t node = 0;
            for (auto ch : Text(word)) {
                auto [it, added] = nodes[node].edges.emplace(ch, nodes.size());
                node = it->second;
                if (added) nodes.emplace_back();
            }
            nodes[node].word = true;
        }
    }
    size_t longest(Text text) const {
        size_t node = 0, length = 0;
        for (size_t i = 0; i < text.size(); ++i) {
            auto it = nodes[node].edges.find(text[i]);
            if (it == nodes[node].edges.end()) break;
            node = it->second;
            if (nodes[node].word) length = i + 1;
        }
        return length;
    }
};

bool han(char16_t c) {
    return (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff);
}

template<class Emit>
void segment(Text text, Emit emit) {
    if (text.empty()) return;
    static const Dictionary icu;
    static const Trie terms;
    UErrorCode status = U_ZERO_ERROR;
    std::unique_ptr<UBreakIterator, decltype(icu.close)> iter(
        icu.open(UBRK_WORD, "zh", text.data(), int(text.size()), &status), icu.close);
    require(U_SUCCESS(status) && iter);
    int boundary = 0;
    for (size_t i = 0; i < text.size();) {
        const auto start = i;
        auto ch = text[i];
        if (han(ch)) {
            auto length = terms.longest(text.substr(i));
            if (length) i += length;
            else {
                while (boundary <= int(i)) {
                    boundary = icu.next(iter.get());
                    require(boundary != UBRK_DONE);
                }
                ++i;
                while (i < size_t(boundary) && han(text[i]) && !terms.longest(text.substr(i))) ++i;
                // ICU can leave a productive suffix alone (e.g. 图书 + 馆).
                constexpr Text suffixes = u"馆器库池锁栈树表";
                if (i - start >= 2 && i < text.size() && suffixes.find(text[i]) != Text::npos &&
                    !terms.longest(text.substr(i)) &&
                    (i + 1 == text.size() || !han(text[i + 1]))) ++i;
            }
        } else if (ch >= 'a' && ch <= 'z') {
            while (i < text.size() && i - start < 40) {
                auto c = text[i];
                if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
                       c == '_' || c == '+' || c == '#')) break;
                ++i;
            }
            if (i - start < 3) continue;
        } else {
            ++i;
            continue;
        }
        emit(text.substr(start, i - start));
    }
}

using Stop = std::unordered_set<std::u16string>;
using Document = std::vector<std::u16string>;
std::string keywords(const Document& fields, const Stop& stop) {
    std::unordered_map<Text, double> weights;
    for (size_t i = 0; i < fields.size(); ++i) {
        const bool body = i + 1 == fields.size();
        std::unordered_map<Text, int> counts;
        segment(fields[i], [&](Text token) {
            if (token.size() >= 2 && token.size() <= 40 && !stop.contains(std::u16string(token)))
                ++counts[token];
        });
        for (auto [word, count] : counts)
            weights[word] += (i == 0 ? 5 : body ? 1 : 3) * (1 + std::log(std::min(count, body ? 4 : 2)));
    }
    std::vector<std::pair<Text,double>> ranked(weights.begin(), weights.end());
    const auto n = std::min<size_t>(48, ranked.size());
    std::partial_sort(ranked.begin(), ranked.begin() + n, ranked.end(), [](auto a, auto b) {
        return a.second == b.second ? a.first < b.first : a.second > b.second;
    });
    double sum = 0;
    for (size_t i = 0; i < n; ++i) sum += ranked[i].second * ranked[i].second;
    std::ostringstream result;
    result << '[' << std::fixed << std::setprecision(6);
    for (size_t i = 0; i < n; ++i) {
        if (i) result << ',';
        // Only Han characters and ASCII identifier characters reach this point.
        result << "[\"" << encode(ranked[i].first) << "\"," << ranked[i].second / std::sqrt(sum) << ']';
    }
    return result.str() + "]";
}
} // namespace

std::string segmentedQuery(const std::string& query) {
    try {
        if (query.size() > 360) return {};
        auto text = decode(query);
        if (text.size() < 4 || !std::all_of(text.begin(), text.end(), han)) return {};
        std::string result;
        int words = 0;
        bool complete = true;
        segment(text, [&](Text word) {
            if (word.size() < 2) { complete = false; return; }
            if (words++) result += ' ';
            result += encode(word);
        });
        if (complete && words >= 2 && words <= 6) return result;
    } catch (...) { /* Exact search stays available without a system dictionary. */ }
    return {};
}

void keywordService(std::istream& in, std::ostream& out) {
    Stop stop;
    std::string line;
    if (!std::getline(in, line) || line.size() > 8192) return;
    std::istringstream words(line);
    for (std::string word; words >> word;) stop.emplace(decode(word));
    unsigned count;
    while (out && in >> count) {
        require(count > 0 && count <= 32);
        std::vector<Document> docs(count);
        size_t budget = 8 * 1024 * 1024;
        for (auto& doc : docs) {
            unsigned fields;
            require(in >> fields && fields >= 2 && fields <= 22);
            for (unsigned j = 0; j < fields; ++j) {
                unsigned size;
                require(in >> size && size <= budget && in.get() == '\n');
                budget -= size;
                std::string bytes(size, '\0');
                require(bool(in.read(bytes.data(), size)));
                doc.push_back(decode(bytes));
            }
        }
        std::vector<std::string> results(count);
        kvali::parallelRanges(count, 1, [&](size_t begin, size_t end) {
            for (auto i = begin; i < end; ++i) results[i] = keywords(docs[i], stop);
        });
        out << '[';
        for (size_t i = 0; i < results.size(); ++i) out << (i ? "," : "") << results[i];
        out << "]\n" << std::flush;
    }
}
