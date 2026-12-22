import { loadEngine, Side, Type } from "./engine.js";
import { CONFIG, Exchange } from "./exchange.js";
import { Traders } from "./traders.js";
import { BookView } from "./book-view.js";
import { count, money, shares, sideName, signedDollars } from "./format.js";
import { narrateHit, narrateOwn } from "./narrate.js";
import { NATIVE_FLOW } from "./native-flow.js";

const $ = (id) => document.getElementById(id);

const MEANINGS = {
  [Type.Limit]: "Trades at your price or better. Whatever’s left waits in line.",
  [Type.Market]: "Trades right now at whatever price is on offer.",
  [Type.IOC]: "Immediate or cancel: trades what it can at your price, drops the rest.",
  [Type.FOK]: "Fill or kill: the full amount right now, or nothing at all.",
  [Type.PostOnly]: "Only waits in line. Refused if it would trade right away.",
};

const NATIVE_NS = [
  ["Match at one price", 8, 9],
  ["Add an order", 13, 22],
  ["Sweep three prices", 19, 22],
  ["Cancel", 26, 35],
  ["Mixed flow", 32, 46],
];

const MAX_ORDER = 500;
const LOG_LINES = 40;

$("theme").addEventListener("click", () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("theme", root.dataset.theme); } catch { /* storage may be blocked */ }
  dispatchEvent(new Event("themechange"));
});

$("bars").innerHTML = NATIVE_NS.map(([name, typical, p99]) => {
  const width = (ns) => (ns / 46) * 100;
  return `<div><span>${name}</span><i><u style="width:${width(p99)}%"></u><s style="width:${width(typical)}%">${typical}</s><em style="left:${width(p99)}%">99% within ${p99}</em></i></div>`;
}).join("");

function start(engine) {
  const exchange = new Exchange(engine);
  const ticket = { side: Side.Buy, type: Type.Limit, price: 10000, qty: 20 };
  const log = [];
  let logChanged = true;
  let traders;
  let paused = false;
  let rate = 4;
  let owed = 0;

  const tell = (text) => { $("story").textContent = text; };

  // --- Engine events ---------------------------------------------------------

  const EVENT_TEXT = {
    accept: (e) => `on_accept(id=${e.id})`,
    reject: (e) => `on_reject(id=${e.id}, reason=${e.reason})`,
    trade: (e) => `on_trade(maker=${e.maker}, taker=${e.taker}, price=${money(e.price)}, qty=${e.qty})`,
    cancel: (e) => `on_cancel(id=${e.id}, qty=${e.qty})`,
    modify: (e) => `on_modify(id=${e.id}, price=${money(e.price)}, qty=${e.qty})`,
    book: (e) => `on_book_update(${sideName(e.side)}, price=${money(e.price)}, level_qty=${e.qty})`,
  };

  exchange.onChange((change) => {
    if (change.op === "reset") return;
    const mine = change.mine || change.makersHit.length > 0;
    if (mine || !$("mine-only").checked) {
      for (const event of change.events) log.push({ kind: event.kind, mine, text: EVENT_TEXT[event.kind](event) });
      if (log.length > LOG_LINES * 4) log.splice(0, log.length - LOG_LINES);
      logChanged = true;
    }
    if (!change.mine) for (const hit of change.makersHit) tell(narrateHit(hit));
  });

  const view = new BookView($("book"), exchange, {
    onPick(price) {
      if (ticket.type === Type.Market) ticket.type = Type.Limit;
      ticket.price = price;
      showTicket();
    },
  });
  addEventListener("themechange", () => view.readColors());
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => view.readColors());

  // --- Order ticket ----------------------------------------------------------

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  function showTicket() {
    ticket.price = clamp(ticket.price, CONFIG.minPrice, CONFIG.maxPrice);
    ticket.qty = clamp(ticket.qty, 1, MAX_ORDER);
    document.querySelector(`[name=side][value="${ticket.side}"]`).checked = true;
    document.querySelector(`[name=type][value="${ticket.type}"]`).checked = true;
    const market = ticket.type === Type.Market;
    $("price").value = market ? "Any" : money(ticket.price);
    $("price").disabled = market;
    $("price").closest(".number").classList.toggle("off", market);
    $("qty").value = ticket.qty;
    $("meaning").textContent = MEANINGS[ticket.type];
    $("send").textContent = `${ticket.side === Side.Buy ? "Buy" : "Sell"} ${ticket.qty}${market ? " now" : ` at ${money(ticket.price)}`}`;
    $("send").classList.toggle("sell", ticket.side === Side.Sell);
    view.ticket = ticket;
  }

  function readTicket() {
    const price = Math.round(Number.parseFloat($("price").value) * 100);
    const qty = Number.parseInt($("qty").value, 10);
    if (ticket.type !== Type.Market && Number.isFinite(price)) ticket.price = price;
    if (Number.isFinite(qty)) ticket.qty = qty;
    showTicket();
  }

  function send() {
    const outcome = exchange.submit({ ...ticket, mine: true });
    view.ticket = null; // show the result, not a preview of sending it again
    tell(narrateOwn(outcome, exchange));
    showOrders();
    return outcome;
  }

  $("ticket").addEventListener("submit", (event) => {
    event.preventDefault();
    readTicket();
    send();
  });
  $("ticket").addEventListener("change", (event) => {
    if (event.target.name === "side") ticket.side = Number(event.target.value);
    if (event.target.name === "type") ticket.type = Number(event.target.value);
    if (event.target.name) showTicket();
    else readTicket();
  });
  for (const button of document.querySelectorAll("[data-step]")) {
    button.addEventListener("click", () => {
      readTicket();
      const [field, step] = button.dataset.step.split(":");
      if (field === "price" && ticket.type === Type.Market) return;
      ticket[field] = field === "qty" && ticket.qty === 1 && step > 0 ? Number(step) : ticket[field] + Number(step);
      showTicket();
    });
  }

  // --- Open orders -----------------------------------------------------------

  let ordersShown = "";
  function showOrders() {
    const orders = exchange.mine().map((order) => ({ order, ahead: exchange.sharesAhead(order) }));
    const state = orders.map(({ order, ahead }) => `${order.id}:${order.qty}:${ahead}`).join();
    $("position").textContent = exchange.position < 0 ? `−${count(-exchange.position)}` : count(exchange.position);
    $("profit").textContent = signedDollars(exchange.profit());
    if (state === ordersShown) return;
    ordersShown = state;
    $("no-orders").hidden = orders.length > 0;
    $("orders").replaceChildren(...orders.map(({ order, ahead }) => {
      const row = document.createElement("li");
      row.className = sideName(order.side);
      const label = document.createElement("div");
      const title = document.createElement("b");
      title.textContent = `${order.side === Side.Buy ? "Buy" : "Sell"} ${order.qty} at ${money(order.price)}`;
      const place = document.createElement("span");
      place.textContent = ahead === 0 ? "First in line" : `${shares(ahead)} ahead`;
      label.append(title, place);
      const act = (text, name, action) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = text;
        button.setAttribute("aria-label", `${name}: ${title.textContent}`);
        button.addEventListener("click", () => { tell(narrateOwn(action(), exchange)); showOrders(); });
        return button;
      };
      const halve = act("Halve", "Halve", () => exchange.modify(order.id, order.price, Math.floor(order.qty / 2)));
      halve.disabled = order.qty < 2;
      row.append(label, halve, act("Cancel", "Cancel", () => exchange.cancel(order.id)));
      return row;
    }));
  }

  // --- Simulated flow --------------------------------------------------------

  function setPaused(value) {
    paused = value;
    owed = 0;
    $("pause").setAttribute("aria-pressed", String(paused));
    $("pause").textContent = paused ? "Play" : "Pause";
  }

  function restart(seed) {
    exchange.reset();
    traders = new Traders(exchange, seed);
    log.splice(0, Math.max(0, log.length - LOG_LINES));
    ticket.side = Side.Buy;
    ticket.type = Type.Limit;
    ticket.qty = 20;
    ticket.price = exchange.best(Side.Buy);
    showTicket();
    showOrders();
    setPaused(false);
  }

  $("pause").addEventListener("click", () => setPaused(!paused));
  $("reset").addEventListener("click", () => {
    restart(Math.floor(Math.random() * 2 ** 32));
    tell("New book, new traders. Click a price, or send the order below.");
  });
  for (const input of document.querySelectorAll("[name=speed]")) {
    input.addEventListener("change", () => { rate = Number(input.value); setPaused(false); });
  }

  // --- Things to try ---------------------------------------------------------

  const total = (levels) => levels.reduce((sum, level) => sum + level.qty, 0);
  const TRIES = {
    queue: () => ({ side: Side.Buy, type: Type.Limit, price: exchange.best(Side.Buy), qty: 20 }),
    sweep: () => ({ side: Side.Buy, type: Type.Market, qty: Math.min(MAX_ORDER, total(engine.levels(Side.Sell, 3)) + 5) }),
    fok: () => {
      const [level] = engine.levels(Side.Sell, 1);
      return { side: Side.Buy, type: Type.FOK, price: level.price, qty: Math.min(MAX_ORDER, level.qty + 25) };
    },
    post: () => ({ side: Side.Buy, type: Type.PostOnly, price: exchange.best(Side.Sell), qty: 20 }),
  };
  $("tries").addEventListener("click", (event) => {
    const button = event.target.closest("[data-try]");
    if (!button) return;
    if (exchange.best(Side.Buy) === null || exchange.best(Side.Sell) === null) restart(Date.now());
    Object.assign(ticket, TRIES[button.dataset.try]());
    setPaused(true);
    showTicket();
    send();
    $("story").append(" Trading is paused so you can look; press Play to go on.");
    $("demo").scrollIntoView({ block: "start" });
  });

  $("mine-only").addEventListener("change", () => {
    if ($("mine-only").checked) log.splice(0, log.length, ...log.filter((line) => line.mine));
    logChanged = true;
  });

  // --- Live occupancy bits ---------------------------------------------------

  const bitRows = [["ask-bits", Side.Sell], ["bid-bits", Side.Buy]].map(([id, side]) => {
    const row = $(id);
    row.style.setProperty("--c", side === Side.Buy ? "var(--buy)" : "var(--sell)");
    row.innerHTML = `<p></p><div>${"<i></i>".repeat(64)}</div>`;
    return { side, caption: row.firstChild, cells: [...row.lastChild.children] };
  });

  function showBits() {
    for (const { side, caption, cells } of bitRows) {
      const levels = engine.levels(side);
      if (levels.length === 0) {
        caption.textContent = `${side === Side.Buy ? "Buyers" : "Sellers"}: nobody waiting`;
        for (const cell of cells) cell.className = "";
        continue;
      }
      const best = levels[0].price - CONFIG.minPrice;
      const word = best >> 6;
      const lit = new Set(levels.map((level) => level.price - CONFIG.minPrice).filter((index) => index >> 6 === word).map((index) => index & 63));
      cells.forEach((cell, bit) => { cell.className = bit === (best & 63) ? "best" : lit.has(bit) ? "on" : ""; });
      caption.textContent = side === Side.Buy
        ? `Buyers: highest set bit is ${best & 63}, so the best bid is ${money(levels[0].price)}`
        : `Sellers: lowest set bit is ${best & 63}, so the best ask is ${money(levels[0].price)}`;
    }
  }

  // --- Frame loop ------------------------------------------------------------

  function showLog() {
    if (!logChanged) return;
    logChanged = false;
    $("log").replaceChildren(...log.slice(-LOG_LINES).reverse().map((line) => {
      const item = document.createElement("li");
      item.className = `event-${line.kind}${line.mine ? " own" : ""}`;
      item.textContent = line.text;
      return item;
    }));
  }

  let last = performance.now();
  let lastText = 0;
  function frame(now) {
    const elapsed = Math.min(now - last, 100);
    last = now;
    if (!paused) {
      owed += (elapsed / 1000) * rate;
      for (; owed >= 1; owed--) traders.step();
    }
    view.draw(now);
    if (now - lastText > 180) {
      lastText = now;
      showOrders();
      showLog();
      showBits();
      const bid = exchange.best(Side.Buy);
      const ask = exchange.best(Side.Sell);
      $("book").setAttribute("aria-label", `Order book. Best bid ${bid === null ? "none" : money(bid)}, best ask ${ask === null ? "none" : money(ask)}, ${exchange.orders.size} orders waiting.`);
    }
    requestAnimationFrame(frame);
  }

  restart(20261222);
  document.fonts.ready.then(() => view.resize());
  requestAnimationFrame(frame);

  startChecks(engine);
  return { exchange, ticket };
}

// --- Correctness and speed runs ------------------------------------------------

const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 0));

function startChecks(engine) {
  const buttons = [$("diff-run"), $("speed-run")];
  const show = (name, value, note, verdict = "") => {
    $(`${name}-result`).textContent = value;
    $(`${name}-note`).textContent = note;
    $(`${name}-result`).parentElement.className = `result ${verdict}`;
  };
  const guarded = (name, run) => async () => {
    for (const button of buttons) button.disabled = true;
    try {
      await run();
    } catch (error) {
      show(name, "Stopped", `The run failed: ${error.message}`, "bad");
    }
    for (const button of buttons) button.disabled = false;
  };

  $("diff-run").addEventListener("click", guarded("diff", async () => {
    const books = 40;
    const operations = 2500;
    const seed = Math.floor(Math.random() * 1e9);
    let mismatches = 0;
    for (let i = 0; i < books; i++) {
      mismatches += engine.difftest(seed + i, operations);
      $("diff-progress").value = (i + 1) / books;
      show("diff", count((i + 1) * operations), "operations compared so far");
      await nextFrame();
    }
    show("diff", `${count(mismatches)} mismatches`, `in ${count(books * operations)} operations, ${books} fresh books, seeds ${seed} to ${seed + books - 1}`, mismatches === 0 ? "good" : "bad");
  }));

  $("speed-run").addEventListener("click", guarded("speed", async () => {
    const { seed, operations, digest } = NATIVE_FLOW;
    const chunk = operations / 50;
    show("speed", "…", "Preparing the operations");
    $("speed-progress").value = 0;
    await nextFrame();
    engine.prepareFlow(seed, operations);
    let spent = 0;
    for (let begin = 0; begin < operations; begin += chunk) {
      const started = performance.now();
      engine.runFlow(begin, begin + chunk);
      spent += performance.now() - started;
      $("speed-progress").value = (begin + chunk) / operations;
      await nextFrame();
    }
    const same = engine.flowDigest() === digest;
    show(
      "speed",
      `${(operations / spent / 1000).toFixed(1)}M/s`,
      same ? `on your device. Final book hash ${digest}, same as the native build.` : `but the final book hash ${engine.flowDigest()} differs from the native build's ${digest}.`,
      same ? "good" : "bad",
    );
  }));
}

loadEngine().then((engine) => { globalThis.matchbook = start(engine); }).catch((error) => {
  document.body.classList.add("failed");
  $("story").textContent = "The engine couldn’t start in this browser. It needs WebAssembly; a current Chrome, Firefox, Safari or Edge will run it.";
  console.error(error);
});
