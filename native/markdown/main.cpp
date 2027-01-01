#include "../core/performance.h"
#include <charconv>
#include <iostream>
#include <string>
#include <string_view>

namespace {
using View = std::string_view;
constexpr auto none = View::npos;
constexpr View spaces = " \t\v\f\r";

void quote(std::ostream& out, View text) {
    constexpr char hex[] = "0123456789abcdef";
    out.put('"');
    size_t start = 0;
    for (size_t i = 0; i < text.size(); ++i) {
        unsigned char c = text[i];
        if (c >= 32 && c != '"' && c != '\\') continue;
        out << text.substr(start, i - start);
        if (c < 32) out << "\\u00" << hex[c >> 4] << hex[c & 15];
        else out << '\\' << char(c);
        start = i + 1;
    }
    out << text.substr(start) << '"';
}

// Keep the original line for excerpts, but ignore inline code for link discovery.
std::string withoutCode(View line) {
    std::string result;
    size_t i;
    while ((i = line.find('\x60')) != none) {
        result += line.substr(0, i);
        line.remove_prefix(i + 1);
        auto end = line.find('\x60');
        if (end == none) {
            result += '\x60';
            break;
        }
        line.remove_prefix(end + 1);
    }
    result += line;
    return result;
}

void anchors(std::ostream& out, View text, bool& first) {
    size_t close = 0;
    for (size_t i = 0; (i = text.find('[', i)) != none; ++i) {
        if (i && (text[i-1] == '\\' || text[i-1] == '!')) continue;
        if (close <= i) close = text.find(']', i);
        if (close == none) break;
        View name;
        if (text.substr(i, 3) == "[[#" && text.substr(close, 2) == "]]") {
            auto target = text.substr(i + 3, close - i - 3);
            auto pipe = target.find('|');
            if (pipe != target.size() - 1) name = target.substr(0, pipe);
        }
        if (!name.empty()) {
            i = close + 1;
        } else if (text.substr(close, 3) == "](#") {
            auto end = text.find(')', close + 3);
            if (end != none && end > close + 3) {
                name = text.substr(close + 3, end - close - 3);
                i = end;
            }
        }
        if (name.empty()) continue;
        if (!first) out.put(',');
        first = false;
        quote(out, name);
    }
}

void parse(std::ostream& out, View input) {
    View fence;
    std::string body, excerpt;
    bool inSection = false, firstAnchor = true, firstLine = true;
    auto finish = [&] {
        out << "],";
        quote(out, excerpt);
        out << ']';
        excerpt.clear();
    };
    out << "[[";
    for (;;) {
        auto end = input.find('\n');
        auto line = input.substr(0, end);
        if (end != none && line.ends_with('\r')) line.remove_suffix(1);
        if (end != none) input.remove_prefix(end + 1);
        auto start = line.find_first_not_of(' ');
        auto block = start <= 3 ? line.substr(start) : View{};
        if (block.starts_with("\x60\x60\x60") || block.starts_with("~~~")) {
            auto length = block.find_first_not_of(block.front());
            auto marker = block.substr(0, length);
            if (fence.empty()) fence = marker;
            else if (marker.starts_with(fence) && block.find_first_not_of(spaces, marker.size()) == none)
                fence = {};
        } else if (fence.empty()) {
            start = line.find_first_not_of(spaces);
            auto trimmed = start == none ? View{} : line.substr(start);
            auto level = trimmed.find_first_not_of('#');
            if (start <= 3 && level >= 1 && level <= 6 && spaces.find(trimmed[level]) != none
                && trimmed.size() > level + 1) {
                if (inSection) {
                    finish();
                    out << ',';
                }
                inSection = true;
                firstAnchor = true;
                out << '[' << level << ',';
                quote(out, trimmed.substr(level));
                out << ",[";
            } else {
                auto plain = withoutCode(line);
                if (!firstLine) body += '\n';
                firstLine = false;
                body += plain;
                if (inSection && !trimmed.empty()) {
                    if (!excerpt.empty()) excerpt += '\n';
                    excerpt += line;
                    anchors(out, plain, firstAnchor);
                }
            }
        }
        if (end == none) break;
    }
    if (inSection) finish();
    out << "],";
    quote(out, body);
    out << "]\n" << std::flush;
}
}

// Multiple byte-counted UTF-8 documents per authenticated session. No paths or disk access.
int markdownService(std::istream& in, std::ostream& out) {
    char header[16];
    while (out && in.getline(header, sizeof header)) {
        unsigned size = 0;
        auto end = header + in.gcount() - 1;
        auto parsed = std::from_chars(header, end, size);
        if (parsed.ec != std::errc{} || parsed.ptr != end || size > 4 * 1024 * 1024) return 1;
        std::string text(size, '\0');
        if (!in.read(text.data(), size)) return 1;
        kvali::perf::Timer timer{kvali::perf::Markdown};
        parse(out, text);
    }
    return 0;
}
