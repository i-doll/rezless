// rezless <-> SLua bridge, compiled with SLua's VM and compiler to a
// standalone WebAssembly module (see scripts/build-slua-wasm.sh).
//
// Each wasm instance hosts one SLua script. JavaScript drives it through the
// `rz_*` exports and answers `ll.*` / `llcompat.*` calls, the clock, timer
// scheduling and event-handler registration through the `rezless` imports.

#include "lua.h"
#include "lualib.h"
#include "luacode.h"
#include "llsl.h"
#include "ldo.h"

#include "Luau/Ast.h"
#include "Luau/Common.h"
#include "Luau/LSLBuiltins.h"
#include "Luau/BytecodeBuilder.h"
#include "Luau/Compiler.h"
#include "Luau/Parser.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#define RZ_EXPORT extern "C" __attribute__((used, visibility("default")))
#define RZ_IMPORT(name) __attribute__((import_module("rezless"), import_name(name)))

// ---- Imports (implemented in packages/vm/src/slua/engine.ts) ----

// Run ll function `fn` with `nargs` arguments on L's stack. Returns the number
// of results it pushed, RZ_ERROR with an error message pushed, RZ_KILL to
// stop the script (llDie, llResetScript, a crash), or RZ_NATIVE to have SLua's
// own implementation answer (only for the functions rz_add_ll wraps), or,
// for an error SLua's own function raised under rz_call_native, RZ_RETHROW
// to raise it again from the top of the stack or RZ_RETHROW_MEMORY to run
// out of memory again. A call that sleeps returns
// its results and asks for a break (rz_request_break), as SLua's host does.
extern "C" RZ_IMPORT("rz_call") int rz_host_call(lua_State* L, int fn, int compat, int nargs);
extern "C" RZ_IMPORT("rz_clock") double rz_host_clock();
extern "C" RZ_IMPORT("rz_set_timer") void rz_host_set_timer(double seconds);
// Whether `name` may be (un)registered as an LLEvents handler.
extern "C" RZ_IMPORT("rz_event_registered") int rz_host_event_registered(const char* name, int len, int registered);
extern "C" RZ_IMPORT("rz_print") void rz_host_print(const char* text, int len);

static const int RZ_ERROR = -2;
static const int RZ_KILL = -3;
static const int RZ_NATIVE = -4;
static const int RZ_RETHROW = -5;
static const int RZ_RETHROW_MEMORY = -6;

// ---- Script instance ----

struct RzScript : lua_SLRuntimeState
{
    lua_State* GL = nullptr;     // main state
    lua_State* thread = nullptr; // sandboxed thread that owns the script's globals
    // The thread the top level and every handler run on, kept in slot 1 of
    // `thread`'s stack so its memory counts towards the script's (as SLua's host).
    // An event fired while a handler runs gets a thread of its own in the next
    // slot until it ends: `handlers` slots are in use and `handler` is the last.
    lua_State* handler = nullptr;
    int handlers = 1;
    int threadRef = LUA_NOREF;
    int handleEventRef = LUA_NOREF;
    int lleventsRef = LUA_NOREF;
    size_t bytecodeSize = 0; // without coverage instrumentation, as SLua charges it
    bool breakPending = false;
    // llScriptProfiler(PROFILE_SCRIPT_MEMORY): the most memory the script has
    // used since profiling started, and an upper bound on its use since that
    // was last measured exactly.
    bool profiling = false;
    int peak = 0;
    int profileBound = 0;
    bool inExecution = false;
    int memoryLimit = 0; // 0: not enforced
    int exactSize = 0;
    int maxPossibleSize = 0;
    lua_OpaqueGCObjectSet freeObjects;
    std::string scratch;    // string results handed to JavaScript
    std::string trace;      // the call stack of the last run that failed with a string
    bool coverage = false;  // the script calls the coverage counters
    std::string plan;       // coverage plan, JSON
    std::string ruleLists;  // the tables written for ll calls, JSON (see RuleListFinder)
    std::vector<int32_t> statementHits;
    std::vector<int32_t> branchHits; // [true, false] per branch
    std::vector<int32_t> functionHits;
    // A test's ScriptError: the id JavaScript gave the next error an ll call
    // raises, each such error's exact text with its id, and the id of the
    // last uncaught error (-1 if it wasn't one).
    int pendingRaise = -1;
    std::unordered_map<std::string, int> raised;
    int raisedId = -1;
};

static RzScript* rz(lua_State* L)
{
    return static_cast<RzScript*>(lua_getthreaddata(L));
}

static void userthread_callback(lua_State* LP, lua_State* L)
{
    if (LP)
        lua_setthreaddata(L, lua_getthreaddata(LP));
}

static int ll_forward(lua_State* L)
{
    int compat = lua_toboolean(L, lua_upvalueindex(1));
    int fn = (int)lua_tonumber(L, lua_upvalueindex(2));
    int r = rz_host_call(L, fn, compat, lua_gettop(L));
    // SLua's own function runs in this call's frame: its compat flag is upvalue 1 here too.
    if (r == RZ_NATIVE)
        return lua_tocfunction(L, lua_upvalueindex(3))(L);
    if (r >= 0)
        return r;
    if (r == RZ_KILL)
        lua_killerror(L, "rezless: script stopped");
    // Out of memory stays a memory error.
    if (r == RZ_RETHROW_MEMORY)
        luaD_throw(L, LUA_ERRMEM);
    // Error message on top: prefix the caller's position, as luaL_error does.
    luaL_where(L, 1);
    lua_insert(L, -2);
    lua_concat(L, 2);
    RzScript* s = rz(L);
    if (r == RZ_ERROR && s->pendingRaise >= 0)
    {
        size_t len;
        const char* text = lua_tolstring(L, -1, &len);
        s->raised[std::string(text, len)] = s->pendingRaise;
        s->pendingRaise = -1;
    }
    lua_error(L);
}

static int used_memory(RzScript* s);

// As SLua's host (Executor/src/Executor.cpp): the script's own memory in KB.
static int rz_gcinfo(lua_State* L)
{
    RzScript* s = rz(L);
    lua_pushnumber(L, (double)used_memory(s) / 1024);
    return 1;
}

// coroutine.running() as Second Life answers it: nil on the thread the top
// level and the handlers run on, the coroutine inside one.
static int rz_corunning(lua_State* L)
{
    RzScript* s = rz(L);
    for (int slot = 1; slot <= s->handlers; slot++)
    {
        if (lua_tothread(s->thread, slot) == L)
        {
            lua_pushnil(L);
            return 1;
        }
    }
    lua_pushthread(L);
    return 1;
}

// The libraries SLua's host gives scripts (Executor/src/Executor.cpp kSafeLuaLibs).
static const luaL_Reg kSafeLuaLibs[] = {
    {"", luaopen_base},
    {LUA_COLIBNAME, luaopen_coroutine},
    {LUA_TABLIBNAME, luaopen_table},
    {LUA_OSLIBNAME, luaopen_os},
    {LUA_STRLIBNAME, luaopen_string},
    {LUA_MATHLIBNAME, luaopen_math},
    {LUA_DBLIBNAME, luaopen_debug},
    {LUA_UTF8LIBNAME, luaopen_utf8},
    {LUA_BITLIBNAME, luaopen_bit32},
    {LUA_BUFFERLIBNAME, luaopen_buffer},
    {LUA_VECLIBNAME, luaopen_vector},
    {LUA_CJSONLIBNAME, luaopen_cjson},
    {LUA_LLBASE64LIBNAME, luaopen_llbase64},
    {NULL, NULL},
};

static int rz_print(lua_State* L)
{
    std::string out;
    int n = lua_gettop(L);
    for (int i = 1; i <= n; i++)
    {
        size_t len;
        const char* s = luaL_tolstring(L, i, &len);
        if (i > 1)
            out += '\t';
        out.append(s, len);
        lua_pop(L, 1);
    }
    rz_host_print(out.data(), (int)out.size());
    return 0;
}

// Coverage counters the instrumented script calls.
static int cov_statement(lua_State* L)
{
    auto* s = rz(L);
    size_t id = (size_t)lua_tonumber(L, 1);
    if (id < s->statementHits.size())
        s->statementHits[id]++;
    return 0;
}

static int cov_branch(lua_State* L)
{
    auto* s = rz(L);
    size_t id = (size_t)lua_tonumber(L, 1);
    bool taken = lua_toboolean(L, 2);
    // A third argument takes the count back: a for loop left by break
    // doesn't run out, though the counter after it still runs.
    int delta = lua_gettop(L) >= 3 ? -1 : 1;
    if (id * 2 + 1 < s->branchHits.size())
        s->branchHits[id * 2 + (taken ? 0 : 1)] += delta;
    lua_settop(L, 2);
    return 1;
}

static int cov_function(lua_State* L)
{
    auto* s = rz(L);
    size_t id = (size_t)lua_tonumber(L, 1);
    if (id < s->functionHits.size())
        s->functionHits[id]++;
    return 0;
}

// As SLua's host (Executor/src/Script.cpp interruptHandler / tryYield): a
// pending sleep breaks out of the script at the first point it may yield,
// through any coroutines it is in.
static void interrupt_callback(lua_State* L, int gc)
{
    if (gc >= 0)
        return;
    auto* s = rz(L);
    if (s->breakPending && luaSL_may_interrupt(L) == YieldableStatus::OK)
    {
        s->breakPending = false;
        lua_break(L);
    }
}

// As SLua's host (Executor/src/Script.cpp memoryLimitCallback): refuse an
// allocation that would take the script's own memory past its limit.
static int used_memory(RzScript* s)
{
    return (int)(lua_userthreadsize(s->thread, &s->freeObjects) + s->bytecodeSize);
}

static int before_allocate(lua_State* L, size_t osize, size_t nsize)
{
    auto* s = rz(L);
    if (!s || !s->inExecution || !s->thread || osize >= nsize)
        return 0;
    size_t gain = nsize - osize;
    if (s->memoryLimit != 0)
    {
        if (gain > (size_t)s->memoryLimit)
            return 1;
        s->maxPossibleSize += (int)gain;
        if (s->exactSize == 0 || s->maxPossibleSize > s->memoryLimit)
        {
            int current = used_memory(s);
            int next = current + (int)gain;
            if (next > s->memoryLimit)
            {
                s->exactSize = s->maxPossibleSize = current;
                return 1;
            }
            s->exactSize = s->maxPossibleSize = next;
        }
    }
    // Measure exactly only when the bound says the peak may have been passed.
    if (s->profiling)
    {
        s->profileBound += (int)gain;
        if (s->profileBound > s->peak)
        {
            int next = used_memory(s) + (int)gain;
            if (next > s->peak)
                s->peak = next;
            s->profileBound = next;
        }
    }
    return 0;
}

// Start (or stop) tracking the script's peak memory, from what it uses now.
RZ_EXPORT void rz_profile(RzScript* s, int on)
{
    s->profiling = on != 0;
    if (s->profiling)
        s->peak = s->profileBound = used_memory(s);
}

RZ_EXPORT int rz_peak_memory(RzScript* s)
{
    return s->peak;
}

RZ_EXPORT void rz_request_break(RzScript* s)
{
    s->breakPending = true;
}

RZ_EXPORT void rz_set_memory_limit(RzScript* s, int limit)
{
    s->memoryLimit = limit;
    s->exactSize = 0;
}

RZ_EXPORT void rz_set_random_seed(RzScript* s, uint32_t seed)
{
    lua_setrandomseed(s->GL, seed);
}

RZ_EXPORT RzScript* rz_new()
{
    // Process-wide set-up before running SL scripts: the builtins table
    // (constants, events). Luau's flags stay at their defaults.
    static bool initialized = false;
    if (!initialized)
    {
        luauSL_init_global_builtins(nullptr);
        initialized = true;
    }

    auto* s = new RzScript();
    s->slIdentifier = LUA_SL_IDENTIFIER;
    s->setTimerEventCb = [](lua_State*, double seconds) { rz_host_set_timer(seconds); };
    s->clockProvider = [](lua_State*) { return rz_host_clock(); };
    s->performanceClockProvider = [](lua_State*) { return rz_host_clock(); };
    s->eventHandlerRegistrationCb = [](lua_State*, const char* name, bool registered)
    {
        return rz_host_event_registered(name, (int)strlen(name), registered ? 1 : 0) != 0;
    };

    lua_State* L = luaL_newstate();
    s->GL = L;
    lua_setthreaddata(L, s);
    lua_callbacks(L)->userthread = userthread_callback;
    lua_callbacks(L)->interrupt = interrupt_callback;
    lua_callbacks(L)->beforeallocate = before_allocate;

    // As SLua's host sets up a script environment (Executor/src/Executor.cpp),
    // with the LSL constants SLua's CLI adds.
    for (const luaL_Reg* lib = kSafeLuaLibs; lib->func; lib++)
    {
        lua_pushcfunction(L, lib->func, NULL);
        lua_pushstring(L, lib->name);
        lua_call(L, 1, 0);
    }
    // Scripts can't change environments, which would de-optimize them.
    lua_pushnil(L);
    lua_setglobal(L, "getfenv");
    lua_pushnil(L);
    lua_setglobal(L, "setfenv");
    lua_pushcfunction(L, rz_gcinfo, "gcinfo");
    lua_setglobal(L, "gcinfo");
    lua_getglobal(L, LUA_COLIBNAME);
    lua_pushcfunction(L, rz_corunning, "running");
    lua_setfield(L, -2, "running");
    lua_pop(L, 1);
    luaopen_sl(L, 0);
    luaopen_ll(L, 0);
    lua_pop(L, 1);
    luaSL_set_constant_globals(L);

    // Second Life's print is called lsl_print (debug.info(print, "n")).
    lua_pushcfunction(L, rz_print, "lsl_print");
    lua_setglobal(L, "print");
    return s;
}

// Register `ll.<name>` and `llcompat.<name>` as calls to host function `fn`.
// SLua's own implementations (list and math functions) stay unless `mode`
// is 1. With `mode` 2 the name goes into `llcompat` only, as the functions
// SLua took out of `ll` do. With `mode` 3 the host answers SLua's own
// function first, and returns RZ_NATIVE to let it run, or runs it for a
// mock through rz_call_native.
RZ_EXPORT void rz_add_ll(RzScript* s, const char* name, int fn, int mode)
{
    lua_State* L = s->GL;
    const char* tables[] = {LUA_LLLIBNAME, LUA_LLCOMPATLIBNAME};
    bool replace = mode == 1;
    bool wrap = mode == 3;
    for (int compat = mode == 2 ? 1 : 0; compat < 2; compat++)
    {
        lua_getglobal(L, tables[compat]);
        lua_rawgetfield(L, -1, name);
        bool present = !lua_isnil(L, -1);
        if (!present || replace || wrap)
        {
            lua_pushboolean(L, compat);
            lua_pushnumber(L, fn);
            int upvalues = 2;
            if (present && wrap)
            {
                lua_pushvalue(L, -3);
                upvalues = 3;
            }
            // Named like SLua's own ll functions, for error messages. The VM
            // keeps the pointer, so the name has to outlive the closure.
            static std::unordered_set<std::string> names;
            lua_pushcclosure(L, ll_forward, names.insert(name).first->c_str(), upvalues);
            lua_setfield(L, -3, name);
        }
        lua_pop(L, 2);
    }
}

// For a mock's callOriginal, while the host answers a wrapped ll function:
// run SLua's own function with the `nargs` values on top of L's stack. Its
// result, or the error it raised, replaces them. An error's text goes to
// rz_string and its status is returned.
RZ_EXPORT int rz_call_native(RzScript* s, lua_State* L, int nargs)
{
    lua_pushvalue(L, lua_upvalueindex(3));
    lua_insert(L, -nargs - 1);
    int status = lua_pcall(L, nargs, 1, 0);
    if (status != LUA_OK)
    {
        size_t len;
        const char* text = luaL_tolstring(L, -1, &len);
        s->scratch.assign(text, len);
        lua_pop(L, 1);
    }
    return status;
}

// ---- Coverage instrumentation ----

namespace
{
using namespace Luau;

struct Instrumenter : AstVisitor
{
    Allocator& allocator;
    AstNameTable& names;
    std::string plan;
    int statements = 0, branches = 0, functions = 0;
    std::unordered_set<AstNode*> synthetic;
    std::unordered_map<AstStat*, int> loopIds;
    // `break`s that leave a for loop, with that loop's branch.
    std::unordered_map<AstStat*, int> forBreaks;

    // The breaks in a loop body that leave that loop (not an inner loop).
    struct BreakFinder : AstVisitor
    {
        std::vector<AstStat*> found;
        bool visit(AstStatBreak* b) override
        {
            found.push_back(b);
            return false;
        }
        bool visit(AstStatWhile*) override { return false; }
        bool visit(AstStatRepeat*) override { return false; }
        bool visit(AstStatFor*) override { return false; }
        bool visit(AstStatForIn*) override { return false; }
        bool visit(AstExprFunction*) override { return false; }
    };
    std::unordered_map<AstExprFunction*, std::string> eventNames;
    std::unordered_map<AstExprFunction*, std::string> functionNames;

    Instrumenter(Allocator& allocator, AstNameTable& names)
        : allocator(allocator)
        , names(names)
    {
    }

    static std::string json(const std::string& s)
    {
        std::string out = "\"";
        for (char c : s)
        {
            if (c == '"' || c == '\\')
                out += '\\', out += c;
            else if ((unsigned char)c < 0x20)
            {
                char buf[8];
                snprintf(buf, sizeof(buf), "\\u%04x", c);
                out += buf;
            }
            else
                out += c;
        }
        return out + "\"";
    }

    void entry(const char* type, int id, const Location& loc, const char* kind, const std::string& extra = "")
    {
        if (!plan.empty())
            plan += ",";
        plan += "{\"t\":\"" + std::string(type) + "\",\"id\":" + std::to_string(id) + ",\"line\":" + std::to_string(loc.begin.line + 1) +
                ",\"col\":" + std::to_string(loc.begin.column + 1) + ",\"kind\":\"" + kind + "\"" + extra + "}";
    }

    AstExpr* call(const char* fn, const Location& loc, std::initializer_list<AstExpr*> args)
    {
        AstArray<AstExpr*> argv;
        argv.size = args.size();
        argv.data = static_cast<AstExpr**>(allocator.allocate(sizeof(AstExpr*) * args.size()));
        size_t i = 0;
        for (AstExpr* a : args)
            argv.data[i++] = a;
        auto* func = allocator.alloc<AstExprGlobal>(loc, names.getOrAdd(fn));
        return allocator.alloc<AstExprCall>(loc, func, argv, false, AstArray<AstTypeOrPack>{}, loc);
    }

    AstExpr* number(double v, const Location& loc)
    {
        return allocator.alloc<AstExprConstantNumber>(loc, v);
    }

    AstStat* counter(const char* fn, int id, const Location& loc)
    {
        auto* stat = allocator.alloc<AstStatExpr>(loc, call(fn, loc, {number(id, loc)}));
        synthetic.insert(stat);
        return stat;
    }

    // A constant condition only ever goes one way, so it isn't a branch.
    static bool constant(AstExpr* e)
    {
        return e->is<AstExprConstantBool>() || e->is<AstExprConstantNil>() || e->is<AstExprConstantNumber>() ||
               e->is<AstExprConstantString>();
    }

    AstExpr* branch(AstExpr* cond, const char* kind, const Location& loc, bool hasElse)
    {
        if (constant(cond))
            return cond;
        int id = branches++;
        entry("b", id, loc, kind, std::string(",\"else\":") + (hasElse ? "true" : "false"));
        // In parentheses: a call's extra results would otherwise become arguments.
        auto* single = allocator.alloc<AstExprGroup>(cond->location, cond);
        return call("__rz_b", cond->location, {number(id, cond->location), single});
    }

    static const char* statementKind(AstStat* s)
    {
        if (s->is<AstStatLocal>()) return "local";
        if (s->is<AstStatAssign>()) return "assign";
        if (s->is<AstStatCompoundAssign>()) return "compound-assign";
        if (s->is<AstStatExpr>()) return "expression";
        if (s->is<AstStatIf>()) return "if";
        if (s->is<AstStatWhile>()) return "while";
        if (s->is<AstStatRepeat>()) return "repeat";
        if (s->is<AstStatFor>()) return "for";
        if (s->is<AstStatForIn>()) return "for-in";
        if (s->is<AstStatReturn>()) return "return";
        if (s->is<AstStatBreak>()) return "break";
        if (s->is<AstStatContinue>()) return "continue";
        if (s->is<AstStatFunction>()) return "function";
        if (s->is<AstStatLocalFunction>()) return "local-function";
        if (s->is<AstStatBlock>()) return "do";
        return nullptr; // type declarations and the like don't run
    }

    bool visit(AstStatBlock* block) override
    {
        std::vector<AstStat*> body;
        for (AstStat* stat : block->body)
        {
            if (synthetic.count(stat))
            {
                body.push_back(stat);
                continue;
            }
            if (const char* kind = statementKind(stat))
            {
                int id = statements++;
                entry("s", id, stat->location, kind);
                body.push_back(counter("__rz_s", id, stat->location));
            }
            auto leaving = forBreaks.find(stat);
            if (leaving != forBreaks.end())
            {
                auto* undo = allocator.alloc<AstStatExpr>(stat->location,
                    call("__rz_b", stat->location,
                        {number(leaving->second, stat->location), allocator.alloc<AstExprConstantBool>(stat->location, false),
                            allocator.alloc<AstExprConstantBool>(stat->location, true)}));
                synthetic.insert(undo);
                body.push_back(undo);
            }
            body.push_back(stat);
            // A numeric or generic for loop's "not taken" outcome: the loop finished.
            if (stat->is<AstStatFor>() || stat->is<AstStatForIn>())
            {
                int id = branches++;
                loopIds[stat] = id;
                entry("b", id, stat->location, stat->is<AstStatFor>() ? "for" : "for-in", ",\"else\":false");
                auto* done = allocator.alloc<AstStatExpr>(
                    stat->location, call("__rz_b", stat->location, {number(id, stat->location), allocator.alloc<AstExprConstantBool>(stat->location, false)}));
                synthetic.insert(done);
                body.push_back(done);
            }
        }
        block->body.size = body.size();
        block->body.data = static_cast<AstStat**>(allocator.allocate(sizeof(AstStat*) * body.size()));
        for (size_t i = 0; i < body.size(); i++)
            block->body.data[i] = body[i];
        return true;
    }

    // A loop body's "taken" outcome: one more iteration started.
    void enterLoop(AstStat* loop, AstStatBlock* body)
    {
        auto it = loopIds.find(loop);
        if (it == loopIds.end())
            return;
        auto* taken = allocator.alloc<AstStatExpr>(
            loop->location, call("__rz_b", loop->location, {number(it->second, loop->location), allocator.alloc<AstExprConstantBool>(loop->location, true)}));
        synthetic.insert(taken);
        BreakFinder breaks;
        for (AstStat* stat : body->body)
            stat->visit(&breaks);
        for (AstStat* b : breaks.found)
            forBreaks[b] = it->second;
        prepend(body, taken);
    }

    void prepend(AstStatBlock* body, AstStat* stat)
    {
        AstStat** data = static_cast<AstStat**>(allocator.allocate(sizeof(AstStat*) * (body->body.size + 1)));
        data[0] = stat;
        for (size_t i = 0; i < body->body.size; i++)
            data[i + 1] = body->body.data[i];
        body->body.data = data;
        body->body.size++;
    }

    bool visit(AstStatIf* s) override
    {
        s->condition = branch(s->condition, "if", s->location, s->elsebody != nullptr);
        return true;
    }

    bool visit(AstStatWhile* s) override
    {
        s->condition = branch(s->condition, "while", s->location, false);
        return true;
    }

    bool visit(AstStatRepeat* s) override
    {
        s->condition = branch(s->condition, "repeat", s->location, false);
        return true;
    }

    bool visit(AstStatFor* s) override
    {
        enterLoop(s, s->body);
        return true;
    }

    bool visit(AstStatForIn* s) override
    {
        enterLoop(s, s->body);
        return true;
    }

    // `a or b or c`: one branch per term that can short-circuit (a and b),
    // recorded where the term is. Terms are wrapped one level deep, so long
    // chains don't nest calls.
    std::unordered_set<AstExprBinary*> chained;

    void chain(AstExprBinary* e, AstExprBinary::Op op, bool top)
    {
        chained.insert(e);
        const char* kind = op == AstExprBinary::And ? "and" : "or";
        auto* left = e->left->as<AstExprBinary>();
        if (left && left->op == op)
            chain(left, op, false);
        else
            e->left = branch(e->left, kind, e->left->location, true);
        if (!top)
            e->right = branch(e->right, kind, e->right->location, true);
    }

    bool visit(AstExprBinary* e) override
    {
        if ((e->op == AstExprBinary::And || e->op == AstExprBinary::Or) && !chained.count(e))
            chain(e, e->op, true);
        return true;
    }

    // Type functions run in the type checker, not the script.
    bool visit(AstStatTypeFunction*) override
    {
        return false;
    }

    // `function LLEvents.touch_start(...)` names its handler after the event.
    bool visit(AstStatFunction* f) override
    {
        auto* index = f->name->as<AstExprIndexName>();
        auto* owner = index ? index->expr->as<AstExprGlobal>() : nullptr;
        if (owner && owner->name == "LLEvents")
            eventNames[f->func] = index->index.value;
        return true;
    }

    bool visit(AstExprIfElse* e) override
    {
        e->condition = branch(e->condition, "if-expression", e->location, e->hasElse);
        return true;
    }

    // `LLEvents:on("touch_start", function ...)` and `LLEvents.touch_start = function ...`
    // name their handler after the event.
    bool visit(AstExprCall* c) override
    {
        auto* index = c->func->as<AstExprIndexName>();
        if (index && c->self && c->args.size == 2 && (index->index == "on" || index->index == "once"))
        {
            auto* global = index->expr->as<AstExprGlobal>();
            auto* event = c->args.data[0]->as<AstExprConstantString>();
            auto* fn = c->args.data[1]->as<AstExprFunction>();
            if (global && global->name == "LLEvents" && event && fn)
                eventNames[fn] = std::string(event->value.data, event->value.size);
        }
        return true;
    }

    bool visit(AstStatAssign* a) override
    {
        for (size_t i = 0; i < a->vars.size && i < a->values.size; i++)
        {
            auto* fn = a->values.data[i]->as<AstExprFunction>();
            if (!fn)
                continue;
            auto* index = a->vars.data[i]->as<AstExprIndexName>();
            auto* owner = index ? index->expr->as<AstExprGlobal>() : nullptr;
            if (owner && owner->name == "LLEvents")
                eventNames[fn] = index->index.value;
            else if (auto* global = a->vars.data[i]->as<AstExprGlobal>())
                functionNames[fn] = global->name.value;
        }
        return true;
    }

    // `local f = function ... end` names the function after the local.
    bool visit(AstStatLocal* l) override
    {
        for (size_t i = 0; i < l->vars.size && i < l->values.size; i++)
            if (auto* fn = l->values.data[i]->as<AstExprFunction>())
                functionNames[fn] = l->vars.data[i]->name.value;
        return true;
    }

    bool visit(AstExprFunction* f) override
    {
        int id = functions++;
        auto named = eventNames.find(f);
        bool event = named != eventNames.end();
        auto assigned = functionNames.find(f);
        std::string name = event                         ? named->second
                           : f->debugname.value          ? f->debugname.value
                           : assigned != functionNames.end() ? assigned->second
                                                         : "(anonymous)";
        entry("f", id, f->location, event ? "event" : "function", ",\"name\":" + json(name));
        prepend(f->body, counter("__rz_f", id, f->location));
        return true;
    }
};
} // namespace

// ---- Rule lists ----

namespace
{
using namespace Luau;

// The tables a script writes for its `ll.*` and `llcompat.*` calls, for
// rezless to check the rule lists among them. A table counts if it is written
// in the call, or held in a local that the script uses nowhere but as an
// argument to `ll` functions, and has no `[key] = value` items. Each call is written as
// {"fn":name,"args":[table or null, ...]}, and each table as its list items:
// {"c":constant,"line":n} for a global's name, {"n":number} for a number or
// boolean, {"s":1} for a string, and null for anything else.
struct RuleListFinder : AstVisitor
{
    std::vector<AstExprCall*> calls;
    std::unordered_map<AstLocal*, AstExprTable*> tables;
    std::unordered_map<AstLocal*, int> uses;
    std::unordered_map<AstLocal*, int> llUses;

    static bool isLl(AstExpr* func)
    {
        auto* index = func->as<AstExprIndexName>();
        auto* global = index ? index->expr->as<AstExprGlobal>() : nullptr;
        return global && (strcmp(global->name.value, "ll") == 0 || strcmp(global->name.value, "llcompat") == 0);
    }

    bool visit(AstStatLocal* local) override
    {
        for (size_t i = 0; i < local->vars.size && i < local->values.size; i++)
            if (auto* table = local->values.data[i]->as<AstExprTable>())
                tables[local->vars.data[i]] = table;
        return true;
    }

    bool visit(AstExprLocal* ref) override
    {
        uses[ref->local]++;
        return true;
    }

    bool visit(AstExprCall* call) override
    {
        if (!call->self && isLl(call->func))
        {
            calls.push_back(call);
            for (AstExpr* arg : call->args)
                if (auto* ref = arg->as<AstExprLocal>())
                    llUses[ref->local]++;
        }
        return true;
    }

    AstExprTable* table(AstExpr* arg)
    {
        if (auto* table = arg->as<AstExprTable>())
            return table;
        auto* ref = arg->as<AstExprLocal>();
        if (!ref)
            return nullptr;
        auto found = tables.find(ref->local);
        return found != tables.end() && uses[ref->local] == llUses[ref->local] ? found->second : nullptr;
    }

    static std::string item(AstExpr* value)
    {
        while (auto* group = value->as<AstExprGroup>())
            value = group->expr;
        if (auto* global = value->as<AstExprGlobal>())
            return std::string("{\"c\":\"") + global->name.value + "\",\"line\":" + std::to_string(value->location.begin.line + 1) + "}";
        double sign = 1;
        if (auto* unary = value->as<AstExprUnary>(); unary && unary->op == AstExprUnary::Minus)
            value = unary->expr, sign = -1;
        if (auto* number = value->as<AstExprConstantNumber>(); number && std::isfinite(number->value))
        {
            char buf[32];
            snprintf(buf, sizeof(buf), "%.17g", sign * number->value);
            return std::string("{\"n\":") + buf + "}";
        }
        if (sign < 0)
            return "null";
        if (auto* boolean = value->as<AstExprConstantBool>())
            return boolean->value ? "{\"n\":1}" : "{\"n\":0}";
        if (value->is<AstExprConstantString>())
            return "{\"s\":1}";
        return "null";
    }

    std::string json()
    {
        std::string out = "[";
        for (AstExprCall* call : calls)
        {
            std::string args;
            bool any = false;
            for (AstExpr* arg : call->args)
            {
                if (!args.empty())
                    args += ",";
                AstExprTable* found = table(arg);
                // A `[key] = value` item may set a list slot, so such a table isn't followed.
                if (found)
                    for (const AstExprTable::Item& entry : found->items)
                        if (entry.kind == AstExprTable::Item::General)
                            found = nullptr;
                if (!found)
                {
                    args += "null";
                    continue;
                }
                any = true;
                std::string items;
                for (const AstExprTable::Item& entry : found->items)
                {
                    if (entry.kind != AstExprTable::Item::List)
                        continue;
                    if (!items.empty())
                        items += ",";
                    items += item(entry.value);
                }
                args += "[" + items + "]";
            }
            if (!any)
                continue;
            if (out.size() > 1)
                out += ",";
            out += std::string("{\"fn\":\"") + call->func->as<AstExprIndexName>()->index.value + "\",\"args\":[" + args + "]}";
        }
        return out + "]";
    }
};
} // namespace

RZ_EXPORT const char* rz_rule_lists(RzScript* s)
{
    return s->ruleLists.c_str();
}

RZ_EXPORT int rz_rule_lists_len(RzScript* s)
{
    return (int)s->ruleLists.size();
}

// ---- Loading ----

// Compile `source` and load it as the script's main chunk on a new sandboxed
// thread, ready for rz_resume. Returns 0, or 1 with the error in rz_string.
// `flags`: 1 instruments the script for coverage, 2 finds its rule lists.
static int load(RzScript* s, const char* name, const char* source, int sourceLen, int coverage, int ruleLists);

RZ_EXPORT int rz_load(RzScript* s, const char* name, const char* source, int sourceLen, int flags)
{
    try
    {
        s->coverage = (flags & 1) != 0;
        return load(s, name, source, sourceLen, flags & 1, flags & 2);
    }
    catch (std::exception& e)
    {
        s->scratch = std::string("internal error loading script: ") + e.what();
        return 1;
    }
}

static int load(RzScript* s, const char* name, const char* source, int sourceLen, int coverage, int ruleLists)
{
    lua_State* GL = s->GL;
    if (coverage)
    {
        lua_pushcfunction(GL, cov_statement, "__rz_s");
        lua_setglobal(GL, "__rz_s");
        lua_pushcfunction(GL, cov_branch, "__rz_b");
        lua_setglobal(GL, "__rz_b");
        lua_pushcfunction(GL, cov_function, "__rz_f");
        lua_setglobal(GL, "__rz_f");
    }
    luaL_sandbox(GL);
    lua_fixallcollectable(GL);

    Luau::CompileOptions options;
    options.optimizationLevel = 1;
    options.debugLevel = 1;
    options.libraryMemberConstantCb = &luauSL_lookup_constant_cb;

    Luau::Allocator allocator;
    Luau::AstNameTable names(allocator);
    Luau::ParseResult parsed = Luau::Parser::parse(source, sourceLen, names, allocator);
    if (!parsed.errors.empty())
    {
        const auto& e = parsed.errors.front();
        s->scratch = std::string(name) + ":" + std::to_string(e.getLocation().begin.line + 1) + ": " + e.getMessage();
        return 1;
    }
    if (ruleLists)
    {
        RuleListFinder finder;
        parsed.root->visit(&finder);
        s->ruleLists = finder.json();
    }
    if (coverage)
    {
        // Memory is charged for the script's own bytecode, not the instrumentation.
        try
        {
            Luau::BytecodeBuilder plain;
            Luau::compileOrThrow(plain, parsed, names, options);
            s->bytecodeSize = plain.getBytecode().size();
        }
        catch (Luau::CompileError& e)
        {
            s->scratch = std::string(name) + ":" + std::to_string(e.getLocation().begin.line + 1) + ": " + e.what();
            return 1;
        }
        Instrumenter instrumenter(allocator, names);
        parsed.root->visit(&instrumenter);
        s->plan = "[" + instrumenter.plan + "]";
        s->statementHits.assign(instrumenter.statements, 0);
        s->branchHits.assign(instrumenter.branches * 2, 0);
        s->functionHits.assign(instrumenter.functions, 0);
    }

    Luau::BytecodeBuilder bcb;
    try
    {
        Luau::compileOrThrow(bcb, parsed, names, options);
    }
    catch (Luau::CompileError& e)
    {
        s->scratch = std::string(name) + ":" + std::to_string(e.getLocation().begin.line + 1) + ": " + e.what();
        return 1;
    }
    std::string bytecode = bcb.getBytecode();
    if (!coverage)
        s->bytecodeSize = bytecode.size();

    // As SLua's CLI runs a script: user allocations on a sandboxed thread.
    lua_setmemcat(GL, LUA_FIRST_USER_MEMCAT);
    lua_State* L = lua_newthread(GL);
    s->threadRef = lua_ref(GL, -1);
    lua_pop(GL, 1);
    lua_setmemcat(GL, 0);
    s->thread = L;
    luaL_sandboxthread(L);

    // Second Life makes a new function each time a function expression runs,
    // where Luau would hand back one it shares. Luau shares a function only
    // with the environment the chunk was loaded with, so load it with the
    // shared globals and run it with the script's own.
    std::string chunk = std::string("=") + name;
    lua_pushvalue(GL, LUA_GLOBALSINDEX);
    lua_xmove(GL, L, 1);
    if (luau_load(L, chunk.c_str(), bytecode.data(), bytecode.size(), -1) != 0)
    {
        s->scratch = lua_tostring(L, -1);
        lua_pop(L, 2);
        return 1;
    }
    lua_remove(L, -2);
    lua_pushvalue(L, LUA_GLOBALSINDEX);
    lua_setfenv(L, -2);
    // What the script starts with costs it nothing (as SLua's host, which
    // collects these before it creates the handler thread).
    s->freeObjects = lua_collectfreeobjects(L);
    // As SLua's host: stage the main function on the persistent handler thread,
    // which sits in slot 1 of the instance thread's stack.
    lua_newthread(L);
    lua_insert(L, 1);
    s->handler = lua_tothread(L, 1);
    lua_xmove(L, s->handler, 1);

    // LLEvents and LLTimers come after the free objects, so naming them in the
    // script doesn't make them free, and they stay on the instance thread's
    // stack, so setting their globals to nil frees nothing (as in Second Life).
    // The timer manager pops LLEvents from the top of the stack.
    luaSL_createeventmanager(L);
    s->lleventsRef = lua_ref(L, -1);
    lua_pushvalue(L, -1);
    lua_setglobal(L, "LLEvents");
    lua_pushvalue(L, -1);
    luaSL_createtimermanager(L);
    lua_pushvalue(L, -1);
    lua_setglobal(L, "LLTimers");
    lua_getfield(L, LUA_REGISTRYINDEX, LLEVENTS_HANDLEEVENT_KEY);
    s->handleEventRef = lua_ref(L, -1);
    lua_pop(L, 1);
    return 0;
}

// The handler thread, ready to run LLEvents' dispatcher for `event`: push the
// arguments, then rz_resume(thread, 2 + nargs).
RZ_EXPORT lua_State* rz_event_thread(RzScript* s, const char* event)
{
    int status = lua_costatus(s->thread, s->handler);
    if (status == LUA_COFIN)
        // The stack a handler grew is given back when it ends: Second Life
        // counts none of it against the next event.
        lua_resetthread(s->handler);
    else
    {
        lua_checkstack(s->thread, 1);
        lua_newthread(s->thread);
        if (status == LUA_CONOR)
            // Fired from inside a handler that is still running: that one keeps
            // its slot, and this one runs above it.
            lua_insert(s->thread, ++s->handlers);
        else
            // A handler that failed leaves its thread unusable.
            lua_replace(s->thread, s->handlers);
        s->handler = lua_tothread(s->thread, s->handlers);
    }
    lua_State* T = s->handler;
    lua_getref(T, s->handleEventRef);
    lua_getref(T, s->lleventsRef);
    lua_pushstring(T, event);
    return T;
}

// The instance thread, which owns the script's globals.
RZ_EXPORT lua_State* rz_instance_thread(RzScript* s)
{
    return s->thread;
}

// The handler thread with the script's main function staged on it.
RZ_EXPORT lua_State* rz_main_thread(RzScript* s)
{
    return s->handler;
}

// lua_debugtrace(L), without the coverage counters' frames: an error such as
// running out of memory can be raised inside one.
static std::string debug_trace(RzScript* s, lua_State* L)
{
    std::vector<std::string> frames;
    lua_Debug ar;
    for (int level = 0; lua_getinfo(L, level, "sln", &ar); ++level)
    {
        if (s->coverage && ar.name && strncmp(ar.name, "__rz_", 5) == 0)
            continue;
        std::string frame = ar.source ? ar.short_src : "";
        if (ar.currentline > 0)
            frame += ":" + std::to_string(ar.currentline);
        if (ar.name)
            frame += std::string(" function ") + ar.name;
        frames.push_back(frame + "\n");
    }
    const size_t limit1 = 10, limit2 = 10;
    std::string out;
    for (size_t i = 0; i < frames.size(); ++i)
    {
        out += frames[i];
        if (frames.size() > limit1 + limit2 && i == limit1 - 1)
        {
            out += "... (+" + std::to_string(frames.size() - limit1 - limit2) + " frames)\n";
            i = frames.size() - limit2 - 1;
        }
    }
    return out;
}

// Resume T with nargs values on its stack. Returns LUA_OK, LUA_YIELD, or an
// error status with the message in rz_string and, for a string error, the call
// stack in rz_trace.
// The id of the ScriptError whose exact text this is, or that text with the
// positions error() puts in front when the script raises it again; else -1.
static int raised_id(RzScript* s, std::string text)
{
    for (;;)
    {
        auto it = s->raised.find(text);
        if (it != s->raised.end())
            return it->second;
        // A position is "<source>:<line>: ".
        size_t colon = text.find(':');
        if (colon == std::string::npos || text.find('\n') < colon)
            return -1;
        size_t end = colon + 1;
        while (end < text.size() && text[end] >= '0' && text[end] <= '9')
            ++end;
        if (end == colon + 1 || text.compare(end, 2, ": ") != 0)
            return -1;
        text.erase(0, end + 2);
    }
}

// The next error an ll call raises is the test's ScriptError `id`.
RZ_EXPORT void rz_mark_raise(RzScript* s, int id)
{
    s->pendingRaise = id;
}

// The id of the ScriptError the last failed run ended in, or -1.
RZ_EXPORT int rz_raised(RzScript* s)
{
    return s->raisedId;
}

RZ_EXPORT int rz_resume(RzScript* s, lua_State* T, int nargs)
{
    bool nested = s->inExecution;
    s->inExecution = true;
    s->exactSize = 0;
    int status = lua_resume(T, nullptr, nargs);
    s->inExecution = nested;
    // A break asked for in a run that ended first is moot.
    if (status != LUA_BREAK && status != LUA_YIELD)
        s->breakPending = false;
    if (status != LUA_OK && status != LUA_YIELD && status != LUA_BREAK)
    {
        // As SLua's host words a fault (Executor/src/Script.cpp).
        if (lua_type(T, -1) == LUA_TSTRING)
        {
            size_t len;
            const char* text = lua_tolstring(T, -1, &len);
            s->scratch.assign(text, len);
            s->trace = debug_trace(s, T);
            s->raisedId = raised_id(s, s->scratch);
        }
        else
        {
            s->scratch = std::string("error object is a ") + lua_typename(T, lua_type(T, -1)) + " value";
            s->trace.clear();
            s->raisedId = -1;
        }
        lua_pop(T, 1);
    }
    else if (status == LUA_OK)
        lua_settop(T, 0);
    // An event fired from inside a handler has ended: back to that handler.
    if (T == s->handler && s->handlers > 1 && status != LUA_YIELD && status != LUA_BREAK)
    {
        lua_remove(s->thread, s->handlers--);
        s->handler = lua_tothread(s->thread, s->handlers);
    }
    return status;
}

RZ_EXPORT int rz_isnumber(lua_State* L, int i)
{
    return lua_isnumber(L, i);
}

RZ_EXPORT const char* rz_string(RzScript* s)
{
    return s->scratch.c_str();
}

RZ_EXPORT int rz_string_len(RzScript* s)
{
    return (int)s->scratch.size();
}

RZ_EXPORT const char* rz_trace(RzScript* s)
{
    return s->trace.c_str();
}

RZ_EXPORT int rz_trace_len(RzScript* s)
{
    return (int)s->trace.size();
}

RZ_EXPORT int rz_used_memory(RzScript* s)
{
    return used_memory(s);
}

// ---- Coverage readout ----

RZ_EXPORT const char* rz_plan(RzScript* s)
{
    return s->plan.c_str();
}

RZ_EXPORT int rz_plan_len(RzScript* s)
{
    return (int)s->plan.size();
}

RZ_EXPORT int32_t* rz_hits(RzScript* s, int kind)
{
    auto& v = kind == 0 ? s->statementHits : kind == 1 ? s->branchHits : s->functionHits;
    return v.data();
}

// ---- Stack access for the host ----

enum RzType
{
    RZ_NIL = 0,
    RZ_BOOLEAN = 1,
    RZ_NUMBER = 2,
    RZ_INTEGER = 3,
    RZ_STRING = 4,
    RZ_VECTOR = 5,
    RZ_QUATERNION = 6,
    RZ_UUID = 7,
    RZ_TABLE = 8,
    RZ_FUNCTION = 9,
    RZ_OTHER = 10,
};

RZ_EXPORT int rz_gettop(lua_State* L)
{
    return lua_gettop(L);
}

RZ_EXPORT void rz_settop(lua_State* L, int top)
{
    lua_settop(L, top);
}

// Lua's name for the type of the value at `i`, into the scratch buffer, as
// argument errors give it (luaL_typeerror).
RZ_EXPORT void rz_typename(RzScript* s, lua_State* L, int i)
{
    s->scratch = luaL_typename(L, i);
}

RZ_EXPORT int rz_type(lua_State* L, int i)
{
    switch (lua_type(L, i))
    {
    case LUA_TNIL:
        return RZ_NIL;
    case LUA_TBOOLEAN:
        return RZ_BOOLEAN;
    case LUA_TNUMBER:
        return RZ_NUMBER;
    case LUA_TSTRING:
        return RZ_STRING;
    case LUA_TVECTOR:
        return RZ_VECTOR;
    case LUA_TTABLE:
        return RZ_TABLE;
    case LUA_TFUNCTION:
        return RZ_FUNCTION;
    default:
        break;
    }
    switch (luaSL_lsl_type(L, i))
    {
    case 1: // LST_INTEGER
        return RZ_INTEGER;
    case 6: // LST_QUATERNION
        return RZ_QUATERNION;
    case 4: // LST_KEY
        return RZ_UUID;
    default:
        return RZ_OTHER;
    }
}

RZ_EXPORT double rz_tonumber(lua_State* L, int i)
{
    return lua_tonumber(L, i);
}

RZ_EXPORT int rz_toboolean(lua_State* L, int i)
{
    return lua_toboolean(L, i);
}

// String value at i (strings, uuids as text, anything via tostring) into rz_string.
RZ_EXPORT void rz_tostring(RzScript* s, lua_State* L, int i)
{
    if (lua_type(L, i) == LUA_TSTRING)
    {
        size_t len;
        const char* str = lua_tolstring(L, i, &len);
        s->scratch.assign(str, len);
        return;
    }
    size_t len;
    const char* str = luaL_tolstring(L, i, &len);
    s->scratch.assign(str, len);
    lua_pop(L, 1);
}

static float rz_components[4];

RZ_EXPORT float* rz_tovector(lua_State* L, int i)
{
    const float* v = lua_tovector(L, i);
    for (int k = 0; k < 3; k++)
        rz_components[k] = v ? v[k] : 0;
    return rz_components;
}

RZ_EXPORT float* rz_toquaternion(lua_State* L, int i)
{
    const float* q = luaSL_checkquaternion(L, i);
    for (int k = 0; k < 4; k++)
        rz_components[k] = q[k];
    return rz_components;
}

RZ_EXPORT int rz_objlen(lua_State* L, int i)
{
    return lua_objlen(L, i);
}

RZ_EXPORT void rz_rawgeti(lua_State* L, int i, int n)
{
    lua_rawgeti(L, i, n);
}

RZ_EXPORT void rz_pop(lua_State* L, int n)
{
    lua_pop(L, n);
}

RZ_EXPORT void rz_pushvalue(lua_State* L, int i)
{
    lua_pushvalue(L, i);
}

RZ_EXPORT void rz_pushnil(lua_State* L)
{
    lua_pushnil(L);
}

RZ_EXPORT void rz_pushboolean(lua_State* L, int b)
{
    lua_pushboolean(L, b);
}

RZ_EXPORT void rz_pushnumber(lua_State* L, double n)
{
    lua_pushnumber(L, n);
}

RZ_EXPORT void rz_pushstring(lua_State* L, const char* s, int len)
{
    lua_pushlstring(L, s, len);
}

RZ_EXPORT void rz_pushuuid(lua_State* L, const char* s, int len)
{
    luaSL_pushuuidlstring(L, s, len);
}

RZ_EXPORT void rz_pushvector(lua_State* L, float x, float y, float z)
{
    lua_pushvector(L, x, y, z);
}

RZ_EXPORT void rz_pushquaternion(lua_State* L, double x, double y, double z, double w)
{
    luaSL_pushquaternion(L, x, y, z, w);
}

RZ_EXPORT void rz_newtable(lua_State* L, int narr)
{
    lua_createtable(L, narr, 0);
}

RZ_EXPORT void rz_rawseti(lua_State* L, int i, int n)
{
    lua_rawseti(L, i, n);
}

// Read global `name` of the script onto L's stack.
RZ_EXPORT void rz_getglobal(RzScript* s, const char* name)
{
    lua_getglobal(s->thread, name);
}

// Set global `name` of the script from the value on top of its stack.
RZ_EXPORT void rz_setglobal(RzScript* s, const char* name)
{
    lua_setglobal(s->thread, name);
}

// Scratch memory for the host to pass strings in.
RZ_EXPORT char* rz_buffer(int size)
{
    static std::vector<char> buffer;
    if ((int)buffer.size() < size + 1)
        buffer.resize(size + 1);
    return buffer.data();
}
