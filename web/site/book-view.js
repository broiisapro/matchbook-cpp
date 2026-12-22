// Draws the book: one row per price, one square per share, one cluster per
// order. The order nearest the price is first in line.

import { Side, Type } from "./engine.js";
import { money } from "./format.js";

const DOTS_PER_COLUMN = 3;
const FLASH_MS = 420;

export class BookView {
  constructor(canvas, exchange, { onPick }) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.exchange = exchange;
    this.positions = new Map();
    this.sparks = [];
    this.center = null;
    this.hoverPrice = null;
    this.ticket = null;
    this.calm = matchMedia("(prefers-reduced-motion: reduce)");

    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener("pointermove", (event) => { this.hoverPrice = this.priceAt(event); });
    canvas.addEventListener("pointerleave", () => { this.hoverPrice = null; });
    canvas.addEventListener("click", (event) => onPick(this.priceAt(event)));
    exchange.onChange((change) => this.react(change));
    this.readColors();
    this.resize();
  }

  readColors() {
    const style = getComputedStyle(this.canvas);
    const read = (name) => style.getPropertyValue(name).trim();
    this.colors = {
      ink: read("--ink"), muted: read("--muted"), grid: read("--dot"), bg: read("--bg"),
      buy: read("--buy"), sell: read("--sell"), row: read("--row"),
    };
    this.mono = read("--mono");
  }

  resize() {
    const width = this.canvas.parentElement.clientWidth;
    const compact = width < 560;
    this.dot = compact ? 5 : 7;
    this.pitch = compact ? 7 : 9;
    this.rowHeight = DOTS_PER_COLUMN * this.pitch + (compact ? 7 : 8);
    this.rows = compact ? 15 : 17;
    this.left = compact ? 62 : 84;
    this.right = compact ? 40 : 60;
    this.fontSize = compact ? 13 : 15;
    this.width = width;
    this.height = this.rows * this.rowHeight;
    const scale = Math.min(devicePixelRatio || 1, 3);
    this.canvas.width = Math.round(width * scale);
    this.canvas.height = Math.round(this.height * scale);
    this.canvas.style.height = `${this.height}px`;
    this.context.setTransform(scale, 0, 0, scale, 0, 0);
  }

  rowY(price) {
    return (this.center + (this.rows - 1) / 2 - price) * this.rowHeight;
  }

  priceAt(event) {
    const y = event.clientY - this.canvas.getBoundingClientRect().top;
    return Math.round(this.center + (this.rows - 1) / 2 - (y - this.rowHeight / 2) / this.rowHeight);
  }

  /** Remembers where traded shares were so they can flash as they leave. */
  react(change) {
    if (change.op === "reset") {
      this.positions.clear();
      this.sparks = [];
      this.center = null;
      return;
    }
    if (this.calm.matches || this.sparks.length > 24) return;
    const now = performance.now();
    for (const fill of change.fills) {
      const x = this.positions.get(fill.maker) ?? this.left;
      this.sparks.push({ price: fill.price, x, qty: Math.min(fill.qty, 90), born: now });
    }
  }

  squares(x, y, from, to, color, outline = false) {
    const { context, pitch, dot } = this;
    context.fillStyle = color;
    context.strokeStyle = color;
    context.lineWidth = 1;
    const limit = this.width - this.right - dot;
    for (let i = from; i < to; i++) {
      const left = x + Math.floor(i / DOTS_PER_COLUMN) * pitch;
      if (left > limit) break;
      const top = y + (i % DOTS_PER_COLUMN) * pitch;
      if (outline) context.strokeRect(left + 0.5, top + 0.5, dot - 1, dot - 1);
      else context.fillRect(left, top, dot, dot);
    }
  }

  draw(now) {
    const { context, exchange, colors, pitch } = this;
    const mid = exchange.mid();
    if (this.center === null || this.calm.matches) this.center = Math.round(mid);
    if (this.target === undefined || Math.abs(mid - this.target) > 2) this.target = Math.round(mid);
    if (Math.abs(this.center - this.target) > this.rows) this.center = this.target;
    this.center += (this.target - this.center) * 0.12;
    if (Math.abs(this.center - this.target) < 0.004) this.center = this.target;

    context.clearRect(0, 0, this.width, this.height);
    context.textBaseline = "middle";
    context.font = `400 ${this.fontSize}px ${this.mono}`;

    const bestBid = exchange.best(Side.Buy);
    const plan = this.ticket ? exchange.preview(this.ticket) : { takes: new Map(), rests: 0 };
    const seen = new Set();
    const inset = (this.rowHeight - DOTS_PER_COLUMN * pitch) / 2;
    const top = Math.ceil(this.center + (this.rows - 1) / 2) + 1;

    for (let price = top; price > top - this.rows - 3; price--) {
      const y = this.rowY(price);
      const middle = y + this.rowHeight / 2;
      const queue = exchange.queues.get(price) ?? [];
      const total = queue.reduce((sum, order) => sum + order.qty, 0);
      const side = queue[0]?.side ?? (price <= (bestBid ?? mid) ? Side.Buy : Side.Sell);
      const color = side === Side.Buy ? colors.buy : colors.sell;
      const aimed = this.ticket && this.ticket.type !== Type.Market && this.ticket.price === price;

      if (price === this.hoverPrice || aimed) {
        context.fillStyle = colors.row;
        context.fillRect(0, y, this.width, this.rowHeight);
      }
      context.fillStyle = colors.grid;
      for (let x = this.left; x < this.width - this.right; x += pitch * 4) context.fillRect(x, middle - 1, 2, 2);

      context.textAlign = "left";
      context.fillStyle = queue.length > 0 || aimed ? color : colors.muted;
      context.fillText(money(price), 8, middle);
      if (total > 0) {
        context.textAlign = "right";
        context.fillStyle = colors.muted;
        context.fillText(String(total), this.width - 8, middle);
      }

      let x = this.left;
      for (const order of queue) {
        seen.add(order.id);
        const columns = Math.ceil(order.qty / DOTS_PER_COLUMN);
        const from = this.positions.get(order.id) ?? x + (this.calm.matches ? 0 : pitch * 5);
        const drawn = this.calm.matches || Math.abs(from - x) < 0.3 ? x : from + (x - from) * 0.22;
        this.positions.set(order.id, drawn);
        const taken = plan.takes.get(order.id) ?? 0;
        this.squares(drawn, y + inset, taken, order.qty, order.mine ? colors.ink : color);
        if (taken > 0) this.squares(drawn, y + inset, 0, taken, colors.ink, true);
        x += (columns + 1) * pitch;
      }
      if (aimed && plan.rests > 0) this.squares(x, y + inset, 0, plan.rests, colors.ink, true);
    }

    for (const id of this.positions.keys()) if (!seen.has(id)) this.positions.delete(id);
    this.sparks = this.sparks.filter((spark) => now - spark.born < FLASH_MS);
    for (const spark of this.sparks) {
      const age = (now - spark.born) / FLASH_MS;
      context.globalAlpha = (1 - age) * 0.9;
      this.squares(spark.x - age * 18, this.rowY(spark.price) + inset, 0, spark.qty, colors.ink, true);
    }
    context.globalAlpha = 1;
  }
}
