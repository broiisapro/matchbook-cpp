// The demo exchange: owns the engine's book and rebuilds each price level's
// queue from the engine's own events. The engine decides every outcome; the
// queues here exist only so the page can draw them.

import { Side, Type } from "./engine.js";

export const CONFIG = { minPrice: 1, maxPrice: 20000, maxOrders: 8192, maxLevels: 2048 };

export class Exchange {
  constructor(engine) {
    this.engine = engine;
    this.listeners = new Set();
    this.reset();
  }

  reset() {
    this.engine.open(CONFIG);
    this.orders = new Map();
    this.queues = new Map();
    this.nextId = 1;
    this.counts = { operations: 0, trades: 0, shares: 0 };
    this.lastPrice = null;
    this.position = 0;
    this.cash = 0;
    this.emit({ op: "reset", events: [] });
  }

  onChange(listener) {
    this.listeners.add(listener);
  }

  emit(change) {
    for (const listener of this.listeners) listener(change);
  }

  submit({ side, type, price, qty, mine = false }) {
    const id = this.nextId++;
    const events = this.engine.submit(id, side, type, type === Type.Market ? 0 : price, qty);
    return this.settle({ op: "submit", id, side, type, price, qty, mine, events });
  }

  cancel(id) {
    const order = this.orders.get(id);
    const events = this.engine.cancel(id);
    return this.settle({ op: "cancel", id, mine: Boolean(order?.mine), side: order?.side, price: order?.price, events });
  }

  modify(id, price, qty) {
    const order = this.orders.get(id);
    const events = this.engine.modify(id, price, qty);
    return this.settle({
      op: "modify", id, type: Type.Limit, side: order?.side, price, qty, mine: Boolean(order?.mine), events,
    });
  }

  /** Applies one operation's events and returns what happened, in order. */
  settle(change) {
    const { id: takerId, events } = change;
    const outcome = { ...change, fills: [], rested: 0, killed: 0, rejected: null, makersHit: [] };
    let open = 0;

    for (const event of events) {
      if (event.kind === "accept") {
        open = change.qty;
      } else if (event.kind === "reject") {
        outcome.rejected = event.reason;
      } else if (event.kind === "trade") {
        open -= event.qty;
        const maker = this.orders.get(event.maker);
        outcome.fills.push({ price: event.price, qty: event.qty, maker: event.maker });
        if (maker.mine) {
          outcome.makersHit.push({ id: event.maker, price: event.price, qty: event.qty, left: maker.qty - event.qty, side: maker.side });
          this.book(maker.side, event.price, event.qty);
        }
        if (change.mine) this.book(change.side, event.price, event.qty);
        maker.qty -= event.qty;
        if (maker.qty === 0) this.remove(maker);
        this.counts.trades++;
        this.counts.shares += event.qty;
        this.lastPrice = event.price;
      } else if (event.kind === "cancel") {
        const resting = this.orders.get(event.id);
        if (resting) {
          outcome.removed = event.qty;
          this.remove(resting);
        } else {
          open -= event.qty;
          outcome.killed += event.qty;
        }
      } else if (event.kind === "modify") {
        this.orders.get(event.id).qty = event.qty;
        outcome.reduced = true;
      }
    }

    if (open > 0) {
      outcome.rested = open;
      this.rest({ id: takerId, side: change.side, price: change.price, qty: open, mine: change.mine });
    }
    this.counts.operations++;
    this.emit(outcome);
    return outcome;
  }

  book(side, price, qty) {
    const sign = side === Side.Buy ? 1 : -1;
    this.position += sign * qty;
    this.cash -= sign * qty * price;
  }

  rest(order) {
    this.orders.set(order.id, order);
    if (!this.queues.has(order.price)) this.queues.set(order.price, []);
    this.queues.get(order.price).push(order);
  }

  remove(order) {
    this.orders.delete(order.id);
    const queue = this.queues.get(order.price);
    queue.splice(queue.indexOf(order), 1);
    if (queue.length === 0) this.queues.delete(order.price);
  }

  best(side) {
    return this.engine.levels(side, 1)[0]?.price ?? null;
  }

  /** Mid price in ticks (may be fractional), or the last trade when one-sided. */
  mid() {
    const bid = this.best(Side.Buy);
    const ask = this.best(Side.Sell);
    if (bid !== null && ask !== null) return (bid + ask) / 2;
    return bid ?? ask ?? this.lastPrice ?? 10000;
  }

  /** Profit in ticks with the open position valued at the mid. */
  profit() {
    return this.cash + this.position * this.mid();
  }

  mine() {
    return [...this.orders.values()].filter((order) => order.mine);
  }

  sharesAhead(order) {
    let ahead = 0;
    for (const other of this.queues.get(order.price) ?? []) {
      if (other === order) return ahead;
      ahead += other.qty;
    }
    return ahead;
  }

  /** What an order would do right now: shares taken per resting order, then shares left to rest. */
  preview({ side, type, price, qty }) {
    const takes = new Map();
    const levels = this.engine.levels(side === Side.Buy ? Side.Sell : Side.Buy);
    let left = qty;
    for (const level of levels) {
      const crosses = type === Type.Market || (side === Side.Buy ? level.price <= price : level.price >= price);
      if (!crosses || left === 0) break;
      for (const order of this.queues.get(level.price)) {
        const take = Math.min(left, order.qty);
        if (take === 0) break;
        takes.set(order.id, take);
        left -= take;
      }
    }
    if (type === Type.FOK && left > 0) return { takes: new Map(), rests: 0 };
    if (type === Type.PostOnly && takes.size > 0) return { takes: new Map(), rests: 0 };
    return { takes, rests: type === Type.Limit || type === Type.PostOnly ? left : 0 };
  }
}
