import { Side } from "./engine.js";

/** Prices are integer ticks of one cent. */
export const money = (ticks) => (ticks / 100).toFixed(2);
export const count = (value) => Math.round(value).toLocaleString("en-US");
export const shares = (qty) => `${count(qty)} ${qty === 1 ? "share" : "shares"}`;

export function signedDollars(ticks) {
  const dollars = Math.abs(ticks / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (dollars === "0.00") return "$0.00";
  return `${ticks < 0 ? "−" : "+"}$${dollars}`;
}

export const sideName = (side) => (side === Side.Buy ? "buy" : "sell");
