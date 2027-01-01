#define NOMINMAX
#include <windows.h>
#include <delayimp.h>
#include <node_api.h>
#include <cstdint>
#include <deque>
#include <memory>
#include <stdexcept>
#include <string_view>

// In production the Node-API exports live in Kvali.exe (Electron).
static FARPROC WINAPI resolveNode(unsigned event, PDelayLoadInfo info) {
    if (event == dliNotePreLoadLibrary && _stricmp(info->szDll, "node.exe") == 0)
        return reinterpret_cast<FARPROC>(GetModuleHandleW(nullptr));
    return nullptr;
}
extern "C" const PfnDliHook __pfnDliNotifyHook2 = resolveNode;

namespace {
// Only a complete ReadyForQuery(I) releases the single database session.
// A data row can contain arbitrary bytes, so walk frame boundaries.
bool idle(const uint8_t* p, size_t size) {
    while (size) {
        if (size < 5) throw std::runtime_error("short database response");
        const size_t length = (size_t(p[1]) << 24) | (size_t(p[2]) << 16) | (size_t(p[3]) << 8) | p[4];
        if (length < 4 || length >= size) throw std::runtime_error("invalid database frame");
        if (*p == 'Z') {
            if (length != 5 || size != 6 || (p[5] != 'I' && p[5] != 'T' && p[5] != 'E'))
                throw std::runtime_error("invalid transaction state");
            return p[5] == 'I';
        }
        p += length + 1;
        size -= length + 1;
    }
    return false;
}

// One instance per PGlite engine, called only on its Node event loop.
struct Session {
    std::deque<int32_t> queue;
    int32_t owner = 0;
    bool running = false, recovering = false;

    int32_t advance(char op, int32_t id, const uint8_t* bytes, size_t size) {
        if (id <= 0) throw std::runtime_error("invalid connection");
        switch (op) {
        case 'Q':
            if (id == owner && !recovering && !running) {
                running = true;
                return id;
            }
            queue.push_back(id);
            break;
        case 'D':
            if (id != owner || !running) throw std::runtime_error("unexpected query result");
            running = false;
            if (idle(bytes, size)) owner = 0;
            break;
        case 'X':
            std::erase(queue, id);
            if (id == owner && !running && !recovering) {
                recovering = true;
                return -1;
            }
            break;
        case 'R':
            if (id != owner || !recovering || !idle(bytes, size))
                throw std::runtime_error("database recovery failed");
            recovering = false;
            owner = 0;
            break;
        default: throw std::runtime_error("invalid database operation");
        }
        if (owner || queue.empty()) return 0;
        running = true;
        owner = queue.front();
        queue.pop_front();
        return owner;
    }
};

napi_value step(napi_env env, napi_callback_info info) {
    size_t argc = 3, size = 0;
    napi_value args[3], result;
    void *state = nullptr, *data = nullptr;
    int32_t id = 0;
    char op[2]{};
    napi_typedarray_type type;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, &state) != napi_ok || argc < 2 ||
        napi_get_value_string_utf8(env, args[0], op, sizeof op, nullptr) != napi_ok ||
        napi_get_value_int32(env, args[1], &id) != napi_ok ||
        (argc == 3 && (napi_get_typedarray_info(env, args[2], &type, &size, &data, nullptr, nullptr) != napi_ok ||
                       type != napi_uint8_array))) {
        napi_throw_type_error(env, nullptr, "invalid database event");
        return nullptr;
    }
    try {
        const auto next = static_cast<Session*>(state)->advance(op[0], id, static_cast<uint8_t*>(data), size);
        napi_create_int32(env, next, &result);
        return result;
    } catch (const std::exception& error) {
        napi_throw_error(env, nullptr, error.what());
        return nullptr;
    }
}

napi_value create(napi_env env, napi_callback_info) {
    napi_value fn;
    auto state = std::make_unique<Session>();
    if (napi_create_function(env, "step", NAPI_AUTO_LENGTH, step, state.get(), &fn) != napi_ok ||
        napi_add_finalizer(env, fn, state.get(), [](napi_env, void* p, void*) {
            delete static_cast<Session*>(p);
        }, nullptr, nullptr) != napi_ok) {
        napi_throw_error(env, nullptr, "cannot initialize database scheduler");
        return nullptr;
    }
    state.release();
    return fn;
}
}

NAPI_MODULE_INIT() {
    napi_value factory;
    napi_create_function(env, "create", NAPI_AUTO_LENGTH, create, nullptr, &factory);
    return factory;
}
