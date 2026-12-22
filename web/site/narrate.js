// Turns what the engine did to your orders into one plain sentence.

import { Side, Type } from "./engine.js";
import { money, shares, sideName } from "./format.js";

const TYPE_NAMES = {
  [Type.Limit]: "limit", [Type.Market]: "market", [Type.IOC]: "immediate-or-cancel",
  [Type.FOK]: "fill-or-kill", [Type.PostOnly]: "post-only",
};

function describeFills(outcome) {
  const byPrice = new Map();
  for (const fill of outcome.fills) byPrice.set(fill.price, (byPrice.get(fill.price) ?? 0) + fill.qty);
  const total = outcome.fills.reduce((sum, fill) => sum + fill.qty, 0);
  const verb = outcome.side === Side.Buy ? "bought" : "sold";
  if (byPrice.size === 1) return `You ${verb} ${shares(total)} at ${money(outcome.fills[0].price)}`;
  const parts = [...byPrice].map(([price, qty]) => `${qty} at ${money(price)}`);
  const average = outcome.fills.reduce((sum, fill) => sum + fill.qty * fill.price, 0) / total;
  const list = parts.length > 4 ? `${parts.slice(0, 3).join(", ")}, through to ${parts.at(-1)}` : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `You ${verb} ${shares(total)} across ${byPrice.size} prices: ${list}. Average ${money(average)}`;
}

function describeWait(exchange, id) {
  const order = exchange.orders.get(id);
  if (!order) return "";
  const ahead = exchange.sharesAhead(order);
  return ahead === 0 ? "You're first in line at that price." : `${shares(ahead)} arrived earlier and will trade first.`;
}

function rejection(outcome) {
  const name = TYPE_NAMES[outcome.type];
  switch (outcome.rejected) {
    case "would_cross":
      return `Refused. Someone is already ${outcome.side === Side.Buy ? "selling" : "buying"} at ${money(outcome.price)} or better, so this ${name} order would have traded at once.`;
    case "invalid_price":
      return "Refused: that price is outside the range this book accepts.";
    case "invalid_quantity":
      return "Refused: an order needs at least one share.";
    case "unknown_order":
      return "Too late: that order had already traded or been cancelled.";
    case "modify_no_change":
      return "Nothing to change: the order already has that price and size.";
    default:
      return `Refused by the engine: ${outcome.rejected}.`;
  }
}

export function narrateOwn(outcome, exchange) {
  if (outcome.rejected) return rejection(outcome);
  if (outcome.op === "cancel") return `Cancelled. ${shares(outcome.removed)} left the book.`;
  if (outcome.reduced) return `Cut to ${shares(outcome.qty)}. Making an order smaller keeps its place: ${describeWait(exchange, outcome.id).replace(/^You're/, "you're")}`;

  const filled = outcome.fills.length > 0;
  if (!filled && outcome.killed > 0) {
    if (outcome.type === Type.FOK) return `Nothing traded. ${shares(outcome.qty)} weren't available at ${money(outcome.price)}, so the whole order was dropped and the book didn't move.`;
    if (outcome.type === Type.Market) return "Nothing traded: there was no one on the other side.";
    return `Nothing traded: no one was ${outcome.side === Side.Buy ? "selling" : "buying"} at ${money(outcome.price)} or better, and this type never waits.`;
  }
  if (!filled) return `Your ${sideName(outcome.side)} for ${shares(outcome.rested)} is waiting at ${money(outcome.price)}. ${describeWait(exchange, outcome.id)}`;

  const own = outcome.makersHit.reduce((sum, hit) => sum + hit.qty, 0);
  const traded = describeFills(outcome) + (own > 0 ? `, ${own} of them against your own orders` : "");
  if (outcome.rested > 0) return `${traded}. The other ${outcome.rested} are waiting at ${money(outcome.price)}.`;
  if (outcome.killed > 0) return `${traded}. The other ${outcome.killed} were dropped, because this type never waits.`;
  return `${traded}.`;
}

/** Someone else's order traded with one of yours. */
export function narrateHit(hit) {
  const verb = hit.side === Side.Buy ? "bought" : "sold";
  const rest = hit.left === 0 ? "That order is done." : `${hit.left} still waiting.`;
  return `Your order at ${money(hit.price)} reached the front: you ${verb} ${shares(hit.qty)}. ${rest}`;
}
