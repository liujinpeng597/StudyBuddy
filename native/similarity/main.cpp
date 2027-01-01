#include "../scheduler/scheduler.h"
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <string>
#include <unordered_set>

namespace {
using Text = std::u16string_view;
using Tokens = std::unordered_set<Text>;

// Unicode 17 Script=Han ranges. The caller falls back on other Unicode versions.
bool han(unsigned c) {
    if (c<0x2e80) return false;
    if (c>=0x4e00 && c<=0x9fff) return true;
    static constexpr unsigned ranges[][2]={
        {0x2e80,0x2e99},{0x2e9b,0x2ef3},{0x2f00,0x2fd5},{0x3005,0x3005},
        {0x3007,0x3007},{0x3021,0x3029},{0x3038,0x303b},{0x3400,0x4dbf},
        {0xf900,0xfa6d},{0xfa70,0xfad9},{0x16fe2,0x16fe3},{0x16ff0,0x16ff6},
        {0x20000,0x2a6df},{0x2a700,0x2b81d},{0x2b820,0x2cead},{0x2ceb0,0x2ebe0},
        {0x2ebf0,0x2ee5d},{0x2f800,0x2fa1d},{0x30000,0x3134a},{0x31350,0x33479}
    };
    for (auto& r:ranges) {
        if (c<r[0]) return false;
        if (c<=r[1]) return true;
    }
    return false;
}

bool word(char16_t c) {
    return (c>=u'a' && c<=u'z') || (c>=u'0' && c<=u'9') || c==u'_' || c==u'+' || c==u'#';
}

// Token views borrow the immutable UTF-16 request until all ranges have joined.
Tokens tokenize(Text text) {
    Tokens tokens;
    for (size_t i=0;i<text.size();) {
        size_t first=i;
        if (word(text[i])) {
            while (i<text.size() && word(text[i])) ++i;
            if (i-first>=2) tokens.insert(text.substr(first,i-first));
            continue;
        }
        size_t points=0;
        while (i<text.size()) {
            unsigned c=text[i];
            if (c>=0xd800 && c<=0xdbff && i+1<text.size() &&
                text[i+1]>=0xdc00 && text[i+1]<=0xdfff)
                c=0x10000+((c-0xd800)<<10)+(text[i+1]-0xdc00);
            if (!han(c)) break;
            i+=c>0xffff ? 2 : 1;
            ++points;
        }
        if (!points) ++i;
        if (points<2) continue;
        // JS matches runs by code point but slices bigrams by UTF-16 unit.
        for (size_t j=first;j+1<i && j-first<500;++j)
            tokens.insert(text.substr(j,2));
    }
    return tokens;
}
}

void similarityService(std::istream& in,std::ostream& out) {
    std::uint32_t size;
    if (!in.read(reinterpret_cast<char*>(&size),4) || !size || size>8*1024*1024 || size%2) return;
    std::u16string body(size/2,0);
    if (!in.read(reinterpret_cast<char*>(body.data()),size) || body.back()!=0) return;
    std::vector<Text> rows;
    for (size_t pos=0;pos<body.size();) {
        auto end=body.find(char16_t{},pos);
        if (end-pos>5000 || rows.size()>=100001) return;
        rows.emplace_back(body.data()+pos,end-pos);
        pos=end+1;
    }
    const auto source=tokenize(rows.front());
    std::vector<double> scores(rows.size()-1);
    if (!source.empty()) kvali::parallelRanges(scores.size(),16,[&](size_t first,size_t last){
        for (size_t i=first;i<last;++i) {
            const auto target=tokenize(rows[i+1]);
            if (target.empty()) continue;
            size_t shared=0;
            for (auto token:target) shared+=source.contains(token);
            scores[i]=double(shared)/std::sqrt(double(source.size()*target.size()));
        }
    });
    out << std::setprecision(17) << '[';
    for (size_t i=0;i<scores.size();++i) {
        if (i) out << ',';
        out << scores[i];
    }
    out << "]\n";
}
