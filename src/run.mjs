// Il giro di una sveglia.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { romeNow, dueSlot, skippedSlots, nextSlot, stopOrders, cage } from './core.mjs';
import { alpaca, gemini, telegram, fakes } from './adapters.mjs';

const readJson = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
function writeJson(file, data) {
  writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
  renameSync(`${file}.tmp`, file);
}

// Su GitHub la macchina sparisce a fine giro: lo stato va salvato nel repository.
export function gitSync(dir) {
  return message => {
    const git = (...a) => execFileSync('git', a, { stdio: 'pipe' });
    git('add', '-A', dir);
    git('-c', 'user.name=trader', '-c', 'user.email=trader@users.noreply.github.com', 'commit', '-m', message);
    git('push');
  };
}

export async function run({ broker, brain, notify, dir, now = romeNow(), force = false, sync = () => {} }) {
  const slot = dueSlot(now, force);
  if (!slot) return { status: 'niente da fare' };
  mkdirSync(join(dir, 'history'), { recursive: true });
  const batonFile = join(dir, 'baton.json'), lockFile = join(dir, 'run.lock');
  const baton = readJson(batonFile);
  const dead = existsSync(lockFile) ? readJson(lockFile) || { slotId: '?' } : null;
  if (!force && !dead && baton?.slotId >= slot.id) return { status: 'già fatta' };
  const tag = `\nrun ${slot.id}`;

  // Se il lucchetto non si riesce a salvare, ci si ferma prima di qualsiasi ordine.
  // L'orario rende unico il file: git rifiuta un commit senza modifiche.
  writeJson(lockFile, { slotId: slot.id, at: new Date().toISOString() });
  sync(`lucchetto ${slot.id}`);
  await notify(`▶️ Sveglia ${slot.name}${tag}`);

  const log = { slotId: slot.id, date: now.date, sent: [], rejected: [], reasoning: '', planNext: baton?.planNext || '' };
  const stoppedToday = new Set(baton?.date === now.date ? baton.stopped : []);
  let attempted = false;
  try {
    if (dead) {
      const mine = (await broker.orders()).filter(o => o.client_order_id?.startsWith(dead.slotId));
      log.interrupted = { slotId: dead.slotId, orders: mine.map(o => o.client_order_id) };
      await notify(`⚠ La sveglia ${dead.slotId} si è interrotta. Sul broker: ${mine.map(o => `${o.client_order_id} (${o.status})`).join(', ') || 'nessun ordine'}${tag}`);
    }
    const skipped = skippedSlots(baton?.slotId, slot.id);
    if (skipped.length) await notify(`⚠ Sveglie saltate: ${skipped.join(', ')}${tag}`);

    const [account, positions, orders, clock] = await Promise.all([broker.account(), broker.positions(), broker.orders(), broker.clock()]);
    const canTrade = slot.trade && clock.is_open;
    let prices = {};
    try { prices = await broker.prices(); }
    catch (e) { await notify(`⚠ Prezzi non disponibili: nessun acquisto. ${e.message}${tag}`); }

    let proposed = [];
    try {
      const d = await brain({ sveglia: slot.name, mercatoAperto: clock.is_open, conto: { equity: account.equity, cash: account.cash },
        posizioni: positions.map(p => ({ symbol: p.symbol, qty: p.qty, carico: p.avg_entry_price, prezzo: p.current_price })),
        ordiniRecenti: orders.slice(0, 20).map(o => ({ symbol: o.symbol, side: o.side, qty: o.qty, status: o.status })),
        prezzi: prices, testimone: baton });
      if (!Array.isArray(d?.orders) || typeof d.reasoning !== 'string' || typeof d.planNext !== 'string') throw new Error('risposta malformata');
      proposed = d.orders; log.reasoning = d.reasoning; log.planNext = d.planNext;
    } catch (e) {
      log.reasoning = 'Cervello non disponibile: applico solo lo stop loss.';
      await notify(`⚠ ${log.reasoning} ${e.message}${tag}`);
    }

    const stops = canTrade ? stopOrders(positions, orders) : [];
    for (const s of stops) stoppedToday.add(s.symbol);
    let allowed = [];
    if (canTrade) {
      const result = cage(proposed.filter(o => !stops.some(s => s.symbol === o?.symbol)),
        { account, positions, orders, prices, blocked: [...stoppedToday] });
      allowed = [...stops, ...result.ok];
      log.rejected = result.rejected;
    } else {
      log.rejected = proposed.map(o => ({ ...o, reason: slot.trade ? 'mercato chiuso' : 'briefing' }));
    }

    for (const order of allowed) {
      const o = { ...order, id: `${slot.id}-${order.symbol}-${order.side}` };
      if (await broker.orderByClientId(o.id)) { console.log(`${o.id} esiste già, non lo rimando`); continue; }
      if (!(await broker.clock()).is_open) { log.rejected.push({ ...o, reason: 'mercato chiuso' }); continue; }
      attempted = true;
      try {
        const r = await broker.submit(o);
        log.sent.push({ ...o, status: r.status });
      } catch (e) {
        let found;
        try { found = await broker.orderByClientId(o.id); } catch { found = undefined; }
        if (found) log.sent.push({ ...o, status: found.status });
        else {
          log.rejected.push({ ...o, reason: found === null ? `non partito: ${e.message}` : 'ESITO SCONOSCIUTO' });
          await notify(`⚠ Ordine ${o.id}: ${found === null ? 'non partito' : 'esito sconosciuto, controlla Alpaca'}${tag}`);
        }
      }
    }

    const pnl = Number(account.equity) - Number(account.last_equity);
    const list = a => a.map(o => `${o.side === 'buy' ? 'compra' : 'vendi'} ${o.qty} ${o.symbol} (${o.reason || o.why})`).join('; ') || 'nessuno';
    const summary = `✅ Fatto · ${slot.name}\nOrdini inviati: ${list(log.sent)}\nRifiutati: ${list(log.rejected)}\nPerché: ${log.reasoning}\nProssima mossa: ${log.planNext}\nP&L giorno: ${pnl.toFixed(2)} $ · conto ${Number(account.equity).toFixed(2)} $\nProssima sveglia: ${nextSlot(slot.id)}${tag}`;
    const next = { ...log, stopped: [...stoppedToday] };
    writeJson(batonFile, next);
    writeJson(join(dir, 'history', `${slot.id}.json`), next);
    rmSync(lockFile);
    sync(`sveglia ${slot.id}`);
    await notify(summary);
    return { status: 'fatta', ...log };
  } catch (e) {
    // Se nessun ordine è partito si chiude pulito; altrimenti il lucchetto resta
    // e la prossima sveglia riconcilia con il broker.
    if (!attempted && !dead) {
      writeJson(batonFile, { ...log, stopped: [...stoppedToday], error: e.message });
      rmSync(lockFile, { force: true });
      sync(`sveglia fallita ${slot.id}`);
    }
    await notify(`❌ Sveglia fallita: ${e.message}${tag}`);
    throw e;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const env = process.env;
  const force = process.argv.includes('--force');
  if (process.argv.includes('--fake')) {
    const f = fakes();
    await run({ ...f, dir: mkdtempSync(join(tmpdir(), 'prova-')), now: { date: '2027-01-04', minutes: 940 } });
    if (env.TELEGRAM_BOT_TOKEN) await telegram(env)('✅ Prova riuscita: Telegram funziona (dati finti, nessun ordine).');
  } else {
    const missing = ['ALPACA_KEY_ID', 'ALPACA_SECRET_KEY', 'GEMINI_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'].filter(k => !env[k]);
    if (missing.length) throw new Error(`Secret mancanti: ${missing.join(', ')}`);
    const r = await run({ broker: alpaca(env), brain: gemini(env), notify: telegram(env), dir: 'state', force,
      sync: env.GITHUB_ACTIONS ? gitSync('state') : undefined });
    console.log(r.status);
  }
}
