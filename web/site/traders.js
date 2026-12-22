// Simulated order flow. A fair price wanders, and traders quote around it,
// change their minds, or pay to trade now. Deterministic for a given seed.

import { Side, Type } from "./engine.js";

const START_PRICE = 10000;
const TARGET_ORDERS = 150;

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Traders {
  constructor(exchange, seed) {
    this.exchange = exchange;
    this.random = mulberry32(seed);
    this.fair = START_PRICE;
    for (let i = 0; i < 1500; i++) this.step();
  }

  between(low, high) {
    return low + Math.floor(this.random() * (high - low + 1));
  }

  step() {
    this.fair += (this.random() - 0.5) * 0.5 + (START_PRICE - this.fair) * 0.0015;
    const resting = this.exchange.orders.size;
    const roll = this.random();
    if (roll < 0.36 * (resting / TARGET_ORDERS)) {
      this.cancelOne();
    } else if (roll > 0.93 && resting > TARGET_ORDERS / 2) {
      this.takeNow();
    } else {
      this.quote();
    }
  }

  quote() {
    const side = this.random() < 0.5 ? Side.Buy : Side.Sell;
    let distance = 0.6;
    while (this.random() < 0.74 && distance < 11) distance++;
    const sign = side === Side.Buy ? -1 : 1;
    const price = Math.round(this.fair + sign * distance);
    const type = this.random() < 0.15 ? Type.PostOnly : Type.Limit;
    this.exchange.submit({ side, type, price, qty: this.between(2, 20) });
  }

  takeNow() {
    const side = this.random() < 0.5 ? Side.Buy : Side.Sell;
    this.exchange.submit({ side, type: Type.Market, price: 0, qty: this.between(4, 45) });
  }

  cancelOne() {
    const ids = [...this.exchange.orders.values()].filter((order) => !order.mine);
    if (ids.length === 0) return;
    this.exchange.cancel(ids[Math.floor(this.random() * ids.length)].id);
  }
}
