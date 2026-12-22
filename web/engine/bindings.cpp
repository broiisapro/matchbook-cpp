// C ABI around the matching engine for the browser demo. The engine sources are
// compiled unchanged; this file only flattens calls and events into 32-bit
// integers, which JavaScript reads straight out of linear memory.
//
// The same file is compiled natively by web/tests/native_digest.cpp, so the
// WebAssembly build is checked against a native build of identical code.

#include <cstddef>
#include <cstdint>
#include <memory>
#include <vector>

#include "lob/config.hpp"
#include "lob/listener.hpp"
#include "lob/order_book.hpp"
#include "lob/types.hpp"
#include "reference/reference_book.hpp"
#include "tools/opgen/differential.hpp"
#include "tools/opgen/opgen.hpp"

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#define MB_EXPORT extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define MB_EXPORT extern "C"
#endif

namespace {

/// Event kinds as seen by JavaScript. Mirrored in web/site/engine.js.
enum EventKind : std::int32_t {
  kAccept = 0,
  kReject = 1,
  kTrade = 2,
  kCancel = 3,
  kModify = 4,
  kBookUpdate = 5,
};

/// Every event is kEventWords integers: the kind followed by its arguments in
/// callback order, padded with zeros.
constexpr std::size_t kEventWords = 5;

/// Levels are kLevelWords integers: price, quantity, order count.
constexpr std::size_t kLevelWords = 3;
constexpr std::size_t kMaxLevelsRead = 512;

/// The demo keeps ids, prices and quantities far below 2^31.
template <class Value>
std::int32_t narrow(Value value) {
  return static_cast<std::int32_t>(value);
}

class EventBuffer final : public lob::Listener {
 public:
  EventBuffer() { words_.reserve(kEventWords * 1024); }

  void clear() { words_.clear(); }
  const std::int32_t* data() const { return words_.data(); }
  std::int32_t count() const { return narrow(words_.size() / kEventWords); }

  void on_accept(lob::OrderId id) override { push(kAccept, narrow(id), 0, 0, 0); }
  void on_reject(lob::OrderId id, lob::RejectReason reason) override {
    push(kReject, narrow(id), narrow(reason), 0, 0);
  }
  void on_trade(lob::OrderId maker_id, lob::OrderId taker_id, lob::Price price,
                lob::Qty qty) override {
    push(kTrade, narrow(maker_id), narrow(taker_id), narrow(price), narrow(qty));
  }
  void on_cancel(lob::OrderId id, lob::Qty cancelled_qty) override {
    push(kCancel, narrow(id), narrow(cancelled_qty), 0, 0);
  }
  void on_modify(lob::OrderId id, lob::Price price, lob::Qty new_qty) override {
    push(kModify, narrow(id), narrow(price), narrow(new_qty), 0);
  }
  void on_book_update(lob::Side side, lob::Price price, lob::Qty new_level_qty) override {
    push(kBookUpdate, narrow(side), narrow(price), narrow(new_level_qty), 0);
  }

 private:
  void push(std::int32_t kind, std::int32_t a, std::int32_t b, std::int32_t c, std::int32_t d) {
    words_.insert(words_.end(), {kind, a, b, c, d});
  }

  std::vector<std::int32_t> words_;
};

struct Session {
  explicit Session(const lob::Config& config) : book(config, events) {}

  EventBuffer events;
  lob::OrderBook book;
};

std::unique_ptr<Session> g_session;
std::int32_t g_levels[kLevelWords * kMaxLevelsRead];

/// The flow the speed run replays: every order type over a wide price range.
constexpr lob::Config kFlowConfig{1, 200000, 1U << 16, 4096};
std::vector<lob::opgen::Op> g_flow;
std::uint64_t g_flow_digest = 0;

/// Same limits as `lobsim difftest`: small enough that capacity cancels and
/// both price edges are hit constantly.
constexpr lob::Config kDiffConfig{1, 500, 512, 16};

}  // namespace

// --- Interactive book -------------------------------------------------------

MB_EXPORT void mb_open(std::int32_t min_price, std::int32_t max_price, std::int32_t max_orders,
                       std::int32_t max_levels) {
  g_session = std::make_unique<Session>(lob::Config{min_price, max_price,
                                                    static_cast<std::uint32_t>(max_orders),
                                                    static_cast<std::uint32_t>(max_levels)});
}

/// Each operation returns the number of events it produced; read them at
/// mb_events() before the next call.
MB_EXPORT std::int32_t mb_submit(std::int32_t id, std::int32_t side, std::int32_t type,
                                 std::int32_t price, std::int32_t qty) {
  g_session->events.clear();
  g_session->book.submit(static_cast<lob::OrderId>(id), static_cast<lob::Side>(side),
                         static_cast<lob::OrderType>(type), price, qty);
  return g_session->events.count();
}

MB_EXPORT std::int32_t mb_cancel(std::int32_t id) {
  g_session->events.clear();
  g_session->book.cancel(static_cast<lob::OrderId>(id));
  return g_session->events.count();
}

MB_EXPORT std::int32_t mb_modify(std::int32_t id, std::int32_t price, std::int32_t qty) {
  g_session->events.clear();
  g_session->book.modify(static_cast<lob::OrderId>(id), price, qty);
  return g_session->events.count();
}

MB_EXPORT const std::int32_t* mb_events() { return g_session->events.data(); }

/// Fills the level buffer with the best levels of one side and returns how
/// many were written.
MB_EXPORT std::int32_t mb_read_levels(std::int32_t side, std::int32_t limit) {
  static lob::LevelInfo levels[kMaxLevelsRead];
  const std::size_t wanted = static_cast<std::size_t>(limit) < kMaxLevelsRead
                                 ? static_cast<std::size_t>(limit)
                                 : kMaxLevelsRead;
  const std::size_t count =
      g_session->book.top_levels(static_cast<lob::Side>(side), std::span(levels, wanted));
  for (std::size_t i = 0; i < count; ++i) {
    g_levels[kLevelWords * i] = narrow(levels[i].price);
    g_levels[kLevelWords * i + 1] = narrow(levels[i].qty);
    g_levels[kLevelWords * i + 2] = narrow(levels[i].order_count);
  }
  return narrow(count);
}

MB_EXPORT const std::int32_t* mb_levels() { return g_levels; }

MB_EXPORT std::int32_t mb_order_count() { return narrow(g_session->book.order_count()); }

// --- Correctness run --------------------------------------------------------

/// Runs one seeded stream through the fast and the reference engine with the
/// repository's own differential harness, comparing every event and the full
/// book digest after every operation. Returns the number of mismatches.
MB_EXPORT std::int32_t mb_difftest(std::uint32_t seed, std::int32_t ops) {
  lob::opgen::OpGenerator generator(seed, kDiffConfig, lob::opgen::all_types_mix());
  const auto result = lob::opgen::run_differential<lob::OrderBook, lob::ref::ReferenceBook>(
      kDiffConfig, generator, static_cast<std::uint64_t>(ops));
  return narrow(result.mismatches);
}

// --- Speed run --------------------------------------------------------------

/// Generates the operations up front so that mb_flow_run() times the engine
/// and nothing else.
MB_EXPORT void mb_flow_prepare(std::uint32_t seed, std::int32_t ops) {
  lob::opgen::OpGenerator generator(seed, kFlowConfig,
                                    lob::opgen::all_types_mix(lob::opgen::wide_mix()));
  g_flow.clear();
  g_flow.reserve(static_cast<std::size_t>(ops));
  for (std::int32_t i = 0; i < ops; ++i) {
    g_flow.push_back(generator.next());
  }
}

/// Replays the prepared operations [begin, end). begin == 0 starts a new book.
/// The book lives across calls so the page can stay responsive.
MB_EXPORT void mb_flow_run(std::int32_t begin, std::int32_t end) {
  static lob::NullListener listener;
  static std::unique_ptr<lob::OrderBook> book;
  if (begin == 0) {
    book = std::make_unique<lob::OrderBook>(kFlowConfig, listener);
  }
  for (std::int32_t i = begin; i < end; ++i) {
    lob::opgen::apply_op(*book, g_flow[static_cast<std::size_t>(i)]);
  }
  if (static_cast<std::size_t>(end) == g_flow.size()) {
    g_flow_digest = book->digest();
    book.reset();
  }
}

/// Digest of the final book, as two 32-bit halves.
MB_EXPORT std::uint32_t mb_flow_digest_high() {
  return static_cast<std::uint32_t>(g_flow_digest >> 32);
}
MB_EXPORT std::uint32_t mb_flow_digest_low() { return static_cast<std::uint32_t>(g_flow_digest); }
