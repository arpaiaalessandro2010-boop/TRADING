// Tutto quello che parla con l'esterno: Alpaca, Gemini, Telegram.
import { UNIVERSE, MAX_POSITIONS, MAX_WEIGHT, STOP } from './core.mjs';

// Indirizzo del conto DEMO, fisso di proposito. Non cambiarlo.
const PAPER = 'https://paper-api.alpaca.markets';
const DATA = 'https://data.alpaca.markets';

async function http(url, options = {}, tries = 1) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return await res.json();
      const err = new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      err.status = res.status;
      throw err;
    } catch (e) {
      if (i >= tries || (e.status >= 400 && e.status < 500 && e.status !== 429)) throw e;
      await new Promise(r => setTimeout(r, 5000 * i));
    }
  }
}

export function alpaca(env) {
  if (env.ALPACA_ENDPOINT && env.ALPACA_ENDPOINT !== PAPER) throw new Error('Solo paper trading: mi rifiuto di partire');
  const headers = { 'APCA-API-KEY-ID': env.ALPACA_KEY_ID, 'APCA-API-SECRET-KEY': env.ALPACA_SECRET_KEY, 'Content-Type': 'application/json' };
  const get = (path, base = PAPER) => http(base + path, { headers }, 3);
  return {
    account: () => get('/v2/account'),
    positions: () => get('/v2/positions'),
    clock: () => get('/v2/clock'),
    orders: () => get(`/v2/orders?status=all&limit=500&after=${new Date(Date.now() - 48 * 3600e3).toISOString()}`),
    async orderByClientId(id) {
      try { return await get(`/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(id)}`); }
      catch (e) { if (e.status === 404) return null; throw e; }
    },
    // Nessun ritentativo: dopo un errore si controlla per id.
    submit: o => http(`${PAPER}/v2/orders`, { method: 'POST', headers, body: JSON.stringify({
      symbol: o.symbol, side: o.side, qty: String(o.qty), type: 'market', time_in_force: 'day', client_order_id: o.id }) }),
    async prices() {
      const r = await get(`/v2/stocks/trades/latest?feed=iex&symbols=${UNIVERSE.join(',')}`, DATA);
      return Object.fromEntries(Object.entries(r.trades).map(([s, t]) => [s, t.p]));
    },
  };
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    orders: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      symbol: { type: 'STRING' }, side: { type: 'STRING', enum: ['buy', 'sell'] },
      qty: { type: 'INTEGER' }, why: { type: 'STRING' } }, required: ['symbol', 'side', 'qty', 'why'] } },
    reasoning: { type: 'STRING' },
    planNext: { type: 'STRING' },
  },
  required: ['orders', 'reasoning', 'planNext'],
};

export function gemini(env) {
  const model = env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
  const system = `Gestisci un conto di paper trading. Universo: ${UNIVERSE.join(' ')}. Massimo ${MAX_POSITIONS} titoli, `
    + `${MAX_WEIGHT * 100}% per titolo, stop ${STOP * 100}%, niente short o leva, solo azioni intere. `
    + 'Il codice applica queste regole. Nel briefing o a mercato chiuso non proporre ordini. '
    + 'Non hai notizie né storico: non inventarli. Rispondi in italiano: reasoning in 3-5 frasi, planNext è cosa controllare la prossima volta.';
  return async context => {
    const r = await http(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(context) }] }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA },
      }),
    }, 3);
    return JSON.parse(r.candidates[0].content.parts.map(p => p.text || '').join(''));
  };
}

export function telegram(env) {
  return async text => {
    try {
      await http(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: text.slice(0, 4000) }),
      });
    } catch (e) {
      console.log(`Telegram non risponde (${e.status || e.name}). La sveglia continua.`);
    }
  };
}

export function fakes() {
  const sent = [];
  return {
    sent,
    broker: {
      account: async () => ({ equity: '100000', cash: '100000', last_equity: '100000' }),
      positions: async () => [],
      clock: async () => ({ is_open: true }),
      orders: async () => sent,
      orderByClientId: async id => sent.find(o => o.client_order_id === id) || null,
      submit: async o => { sent.push({ ...o, qty: String(o.qty), client_order_id: o.id, status: 'filled' }); return { status: 'filled' }; },
      prices: async () => Object.fromEntries(UNIVERSE.map(s => [s, 100])),
    },
    brain: async () => ({ orders: [{ symbol: 'SPY', side: 'buy', qty: 20, why: 'prova' }], reasoning: 'Prova con dati finti.', planNext: 'Controllare SPY.' }),
    notify: async text => console.log(`\n--- NOTIFICA ---\n${text}`),
  };
}
