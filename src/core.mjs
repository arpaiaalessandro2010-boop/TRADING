// Regole, orari e gabbia. Nessuna rete qui dentro.
export const UNIVERSE = ['SPY', 'QQQ', 'IWM', 'AAPL', 'MSFT', 'NVDA', 'GLD', 'TLT'];
export const MAX_POSITIONS = 5;
export const MAX_WEIGHT = 0.20;
export const STOP = -0.03;
export const MAX_LATE_MIN = 60;
export const SLOTS = [
  { hhmm: '0900', name: 'briefing', trade: false },
  { hhmm: '1540', name: 'apertura', trade: true },
  { hhmm: '1830', name: 'metà seduta', trade: true },
  { hhmm: '2140', name: 'chiusura', trade: true },
];

export function romeNow(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute };
}

const toMin = s => +s.slice(0, 2) * 60 + +s.slice(2);
const weekend = date => [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());
export const slotsOf = date => (weekend(date) ? SLOTS.slice(0, 1) : SLOTS)
  .map(s => ({ ...s, id: `${date}-${s.hhmm}` }));

// La sveglia dovuta adesso; force ignora il ritardo.
export function dueSlot(now, force = false) {
  const s = slotsOf(now.date).filter(s => toMin(s.hhmm) <= now.minutes + 2).at(-1);
  if (!s) return null;
  return force || now.minutes - toMin(s.hhmm) <= MAX_LATE_MIN ? s : null;
}

export function skippedSlots(lastId, currentId) {
  if (!lastId || lastId >= currentId) return [];
  const out = [];
  const d = new Date(`${lastId.slice(0, 10)}T12:00:00Z`);
  for (let i = 0; i < 8; i++, d.setUTCDate(d.getUTCDate() + 1)) {
    for (const s of slotsOf(d.toISOString().slice(0, 10))) {
      if (s.id > lastId && s.id < currentId) out.push(s.id);
    }
  }
  return out;
}

export function nextSlot(id) {
  const d = new Date(`${id.slice(0, 10)}T12:00:00Z`);
  for (let i = 0; i < 4; i++, d.setUTCDate(d.getUTCDate() + 1)) {
    const s = slotsOf(d.toISOString().slice(0, 10)).find(s => s.id > id);
    if (s) return `${s.id.slice(0, 10)} ${s.hhmm.slice(0, 2)}:${s.hhmm.slice(2)}`;
  }
}

const isOpen = o => ['new', 'accepted', 'pending_new', 'partially_filled', 'held'].includes(o.status);
const remaining = o => Number(o.qty) - Number(o.filled_qty || 0);

export function stopOrders(positions, orders) {
  return positions.flatMap(p => {
    if (Number(p.avg_entry_price) <= 0) return [];
    const change = Number(p.current_price) / Number(p.avg_entry_price) - 1;
    const selling = orders.filter(o => o.symbol === p.symbol && o.side === 'sell' && isOpen(o))
      .reduce((n, o) => n + remaining(o), 0);
    const qty = Math.floor(Number(p.qty) - selling);
    return change <= STOP && qty > 0
      ? [{ symbol: p.symbol, side: 'sell', qty, why: `stop loss: ${(change * 100).toFixed(1)}% dal carico` }]
      : [];
  });
}

// Il modello propone, questa funzione dispone.
export function cage(proposed, { account, positions, orders, prices, blocked = [] }) {
  const equity = Number(account.equity);
  let cash = Number(account.cash);
  const value = {}, held = {};
  for (const p of positions) {
    value[p.symbol] = Number(p.market_value);
    held[p.symbol] = Number(p.qty);
  }
  for (const o of orders.filter(isOpen)) {
    const amount = remaining(o) * (prices[o.symbol] || 0);
    if (o.side === 'buy') { value[o.symbol] = (value[o.symbol] || 0) + amount; cash -= amount; }
    else held[o.symbol] = (held[o.symbol] || 0) - remaining(o);
  }
  const ok = [], rejected = [], seen = new Set();
  for (const raw of proposed) {
    const o = { symbol: String(raw?.symbol), side: raw?.side, qty: raw?.qty, why: String(raw?.why || '') };
    const no = reason => rejected.push({ ...o, reason });
    const price = prices[o.symbol];
    const key = `${o.symbol}-${o.side}`;
    if (!UNIVERSE.includes(o.symbol)) no('fuori universo');
    else if (!['buy', 'sell'].includes(o.side)) no('lato non valido');
    else if (!Number.isInteger(o.qty) || o.qty <= 0) no('quantità non valida');
    else if (seen.has(key)) no('doppione nella stessa risposta');
    else if (o.side === 'sell') {
      if (o.qty > (held[o.symbol] || 0)) no('niente short');
      else { held[o.symbol] -= o.qty; seen.add(key); ok.push(o); }
    } else {
      // 1% di margine: un ordine a mercato può eseguirsi un po' più in alto.
      const cost = o.qty * price * 1.01;
      if (blocked.includes(o.symbol)) no('venduto per stop oggi');
      else if (!(price > 0)) no('prezzo non disponibile');
      else if (!value[o.symbol] && Object.values(value).filter(v => v > 0).length >= MAX_POSITIONS) no('massimo 5 titoli');
      else if ((value[o.symbol] || 0) + cost > equity * MAX_WEIGHT) no('oltre il 20% del conto');
      else if (cost > cash) no('niente leva');
      else { value[o.symbol] = (value[o.symbol] || 0) + cost; cash -= cost; seen.add(key); ok.push(o); }
    }
  }
  return { ok, rejected };
}
