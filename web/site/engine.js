// Thin JavaScript view of the C ABI in web/engine/bindings.cpp.

import createModule from "./engine.mjs";

export const Side = { Buy: 0, Sell: 1 };
export const Type = { Limit: 0, Market: 1, IOC: 2, FOK: 3, PostOnly: 4 };

const EVENT_WORDS = 5;
const LEVEL_WORDS = 3;
const REJECT_REASONS = [
  "", "duplicate_id", "unknown_order", "invalid_quantity", "invalid_price",
  "capacity_exceeded", "modify_no_change", "unsupported_order_type", "would_cross",
];

const DECODERS = [
  ([id]) => ({ kind: "accept", id }),
  ([id, reason]) => ({ kind: "reject", id, reason: REJECT_REASONS[reason] }),
  ([maker, taker, price, qty]) => ({ kind: "trade", maker, taker, price, qty }),
  ([id, qty]) => ({ kind: "cancel", id, qty }),
  ([id, price, qty]) => ({ kind: "modify", id, price, qty }),
  ([side, price, qty]) => ({ kind: "book", side, price, qty }),
];

export async function loadEngine(options) {
  const wasm = await createModule(options);

  const readEvents = (count) => {
    const start = wasm._mb_events() >> 2;
    const events = [];
    for (let i = 0; i < count; i++) {
      const at = start + i * EVENT_WORDS;
      const [kind, ...args] = wasm.HEAP32.subarray(at, at + EVENT_WORDS);
      events.push(DECODERS[kind](args));
    }
    return events;
  };

  return {
    open: (config) => wasm._mb_open(config.minPrice, config.maxPrice, config.maxOrders, config.maxLevels),
    submit: (id, side, type, price, qty) => readEvents(wasm._mb_submit(id, side, type, price, qty)),
    cancel: (id) => readEvents(wasm._mb_cancel(id)),
    modify: (id, price, qty) => readEvents(wasm._mb_modify(id, price, qty)),
    orderCount: () => wasm._mb_order_count(),

    /** Best levels of one side, best first. */
    levels(side, limit = 512) {
      const count = wasm._mb_read_levels(side, limit);
      const start = wasm._mb_levels() >> 2;
      return Array.from({ length: count }, (_, i) => {
        const [price, qty, orders] = wasm.HEAP32.subarray(start + i * LEVEL_WORDS, start + (i + 1) * LEVEL_WORDS);
        return { price, qty, orders };
      });
    },

    /** Mismatches between the fast and the reference engine over one seeded run. */
    difftest: (seed, ops) => wasm._mb_difftest(seed, ops),

    prepareFlow: (seed, ops) => wasm._mb_flow_prepare(seed, ops),
    runFlow: (begin, end) => wasm._mb_flow_run(begin, end),
    flowDigest() {
      const hex = (half) => (half >>> 0).toString(16).padStart(8, "0");
      return `0x${hex(wasm._mb_flow_digest_high())}${hex(wasm._mb_flow_digest_low())}`;
    },
  };
}
