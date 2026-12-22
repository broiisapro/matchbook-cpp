// Runs against the built site: web/build.sh --native && node --test "web/tests/*.test.mjs"

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { loadEngine, Side, Type } from "../dist/engine.js";
import { Exchange } from "../dist/exchange.js";
import { narrateOwn } from "../dist/narrate.js";
import { NATIVE_FLOW } from "../dist/native-flow.js";
import { Traders } from "../dist/traders.js";

const engine = await loadEngine();

function assertQueuesMatchEngine(exchange) {
  assert.equal(exchange.orders.size, engine.orderCount());
  let levels = 0;
  for (const side of [Side.Buy, Side.Sell]) {
    for (const level of engine.levels(side)) {
      const queue = exchange.queues.get(level.price);
      assert.equal(queue.length, level.orders);
      assert.equal(queue.reduce((sum, order) => sum + order.qty, 0), level.qty);
      assert.ok(queue.every((order) => order.side === side));
      levels++;
    }
  }
  assert.equal(exchange.queues.size, levels);
}

function quietBook() {
  const exchange = new Exchange(engine);
  const add = (side, price, qty, mine = false) => exchange.submit({ side, type: Type.Limit, price, qty, mine });
  return { exchange, add };
}

test("the browser build ends on the same book as a native build", () => {
  const binary = fileURLToPath(new URL("../dist-native/native_digest", import.meta.url));
  const native = execFileSync(binary, [String(NATIVE_FLOW.seed), String(NATIVE_FLOW.operations)], { encoding: "utf8" }).trim();
  engine.prepareFlow(NATIVE_FLOW.seed, NATIVE_FLOW.operations);
  engine.runFlow(0, NATIVE_FLOW.operations / 4);
  engine.runFlow(NATIVE_FLOW.operations / 4, NATIVE_FLOW.operations);
  assert.equal(engine.flowDigest(), native);
  assert.equal(NATIVE_FLOW.digest, native);
});

test("the fast and the reference engine agree", () => {
  for (let seed = 1; seed <= 5; seed++) assert.equal(engine.difftest(seed, 5000), 0);
});

test("the drawn queues always match the engine, and previews match outcomes", () => {
  const exchange = new Exchange(engine);
  const traders = new Traders(exchange, 7);
  assertQueuesMatchEngine(exchange);
  let state = 1;
  const pick = (bound) => (state = (state * 48271) % 2147483647) % bound;

  for (let round = 0; round < 3000; round++) {
    for (let i = 0; i < 5; i++) traders.step();
    const mid = Math.round(exchange.mid());
    const ticket = { side: pick(2), type: pick(5), price: mid + pick(9) - 4, qty: 1 + pick(120) };
    const plan = exchange.preview(ticket);
    const outcome = exchange.submit({ ...ticket, mine: true });
    assert.equal(outcome.rested, outcome.rejected ? 0 : plan.rests);
    const taken = new Map();
    for (const fill of outcome.fills) taken.set(fill.maker, (taken.get(fill.maker) ?? 0) + fill.qty);
    assert.deepEqual(taken, plan.takes);

    const [order] = exchange.mine();
    if (order && pick(2)) exchange.modify(order.id, order.price + pick(3) - 1, 1 + pick(40));
    else if (order) exchange.cancel(order.id);
    assertQueuesMatchEngine(exchange);
  }
  assert.ok(exchange.orders.size > 50, "the simulated book stays populated");
});

test("reducing an order keeps its place and growing it does not", () => {
  const { exchange, add } = quietBook();
  const first = add(Side.Buy, 10000, 20, true).id;
  add(Side.Buy, 10000, 30);
  exchange.modify(first, 10000, 10);
  assert.equal(exchange.sharesAhead(exchange.orders.get(first)), 0);
  exchange.modify(first, 10000, 40);
  assert.equal(exchange.sharesAhead(exchange.orders.get(first)), 30);
});

test("position and profit follow taker fills, maker fills and self-trades", () => {
  const { exchange, add } = quietBook();
  add(Side.Sell, 10002, 10);
  add(Side.Buy, 10000, 10);
  exchange.submit({ side: Side.Buy, type: Type.Market, price: 0, qty: 4, mine: true });
  assert.equal(exchange.position, 4);
  assert.equal(exchange.profit(), 4 * (10001 - 10002));

  add(Side.Buy, 10001, 5, true);
  add(Side.Sell, 10001, 5);
  assert.equal(exchange.position, 9);

  add(Side.Buy, 10001, 6, true);
  const outcome = exchange.submit({ side: Side.Sell, type: Type.IOC, price: 10001, qty: 6, mine: true });
  assert.equal(exchange.position, 9);
  assert.match(narrateOwn(outcome, exchange), /6 of them against your own orders/);
});

test("the story matches what the engine did", () => {
  const { exchange, add } = quietBook();
  const say = (order) => narrateOwn(exchange.submit({ mine: true, ...order }), exchange);
  assert.match(say({ side: Side.Buy, type: Type.Market, price: 0, qty: 5 }), /no one on the other side/);
  add(Side.Sell, 10001, 5);
  add(Side.Sell, 10002, 5);
  assert.match(say({ side: Side.Buy, type: Type.FOK, price: 10001, qty: 6 }), /^Nothing traded\. 6 shares weren't available at 100\.01/);
  assert.match(say({ side: Side.Buy, type: Type.PostOnly, price: 10001, qty: 1 }), /^Refused\. Someone is already selling at 100\.01/);
  assert.match(say({ side: Side.Buy, type: Type.Limit, price: 10002, qty: 12 }), /^You bought 10 shares across 2 prices: 5 at 100\.01 and 5 at 100\.02\. Average 100\.02\. The other 2 are waiting/);
  assert.match(say({ side: Side.Buy, type: Type.Limit, price: 99999, qty: 1 }), /outside the range/);
});
