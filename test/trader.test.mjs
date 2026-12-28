import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { run, gitSync } from '../src/run.mjs';
import { fakes, alpaca } from '../src/adapters.mjs';
import { cage } from '../src/core.mjs';

const at = (h, m, date = '2027-01-04') => ({ date, minutes: h * 60 + m });
function setup() {
  const f = fakes();
  const messages = [];
  f.notify = async t => messages.push(t);
  return { ...f, messages, dir: mkdtempSync(join(tmpdir(), 't-')), now: at(15, 40) };
}
const order = (symbol, qty = 1, side = 'buy') => ({ symbol, side, qty, why: 'x' });
const answer = orders => async () => ({ orders, reasoning: 'r', planNext: 'p' });

test('stessa sveglia due volte: un solo ordine', async () => {
  const s = setup();
  await run(s); await run(s); await run({ ...s, force: true });
  assert.equal(s.sent.length, 1);
});

test('morte dopo il primo ordine: riconcilia e non ricompra', async () => {
  const s = setup();
  writeFileSync(join(s.dir, 'run.lock'), JSON.stringify({ slotId: '2027-01-04-1540' }));
  await s.broker.submit({ ...order('SPY', 20), id: '2027-01-04-1540-SPY-buy' });
  await run(s);
  assert.equal(s.sent.length, 1);
  assert.ok(s.messages.some(m => m.includes('interrotta')));
  assert.ok(!existsSync(join(s.dir, 'run.lock')));
});

test('segnala le sveglie saltate', async () => {
  const s = setup();
  await run({ ...s, now: at(9, 0) });
  await run({ ...s, now: at(21, 40) });
  assert.ok(s.messages.some(m => m.includes('1540') && m.includes('1830') && m.includes('saltate')));
});

test('briefing, mercato chiuso e ritardo: nessun ordine', async () => {
  const s = setup();
  await run({ ...s, now: at(9, 0) });
  s.broker.clock = async () => ({ is_open: false });
  await run(s);
  assert.equal((await run({ ...s, now: at(23, 30) })).status, 'niente da fare');
  assert.equal(s.sent.length, 0);
});

test('il mercato chiude mentre il modello pensa', async () => {
  const s = setup();
  let calls = 0;
  s.broker.clock = async () => ({ is_open: ++calls === 1 });
  await run(s);
  assert.equal(s.sent.length, 0);
});

test('gabbia: universo, peso, quantità, short', () => {
  const state = { account: { equity: '100000', cash: '100000' }, positions: [], orders: [], prices: { SPY: 100, TSLA: 100, QQQ: 100 } };
  const r = cage([order('TSLA'), order('SPY', 400), order('QQQ', -5), order('SPY', 1, 'sell')], state);
  assert.equal(r.ok.length, 0);
  assert.equal(r.rejected.length, 4);
});

test('posizione a -4%: venduta anche se il cervello è rotto', async () => {
  const s = setup();
  s.broker.positions = async () => [{ symbol: 'NVDA', qty: '30', avg_entry_price: '100', current_price: '96', market_value: '2880' }];
  s.brain = async () => JSON.parse('{"orders": [');
  await run(s);
  assert.deepEqual(s.sent.map(o => [o.symbol, o.side, o.qty]), [['NVDA', 'sell', '30']]);
});

test('testimone corrotto: la sveglia va avanti', async () => {
  const s = setup();
  writeFileSync(join(s.dir, 'baton.json'), '{"slot');
  assert.equal((await run(s)).status, 'fatta');
});

test('timeout dopo che il broker ha ricevuto: risulta inviato', async () => {
  const s = setup();
  const real = s.broker.submit;
  s.broker.submit = async o => { await real(o); throw new Error('timeout'); };
  const r = await run(s);
  assert.equal(r.sent.length, 1);
});

test('timeout e broker irraggiungibile: esito sconosciuto, con avviso', async () => {
  const s = setup();
  let down = false;
  const find = s.broker.orderByClientId;
  s.broker.orderByClientId = async id => { if (down) throw new Error('giù'); return find(id); };
  s.broker.submit = async () => { down = true; throw new Error('timeout'); };
  const r = await run(s);
  assert.equal(r.rejected[0].reason, 'ESITO SCONOSCIUTO');
});

test('lucchetto non salvabile: nessun ordine', async () => {
  const s = setup();
  await assert.rejects(run({ ...s, sync: () => { throw new Error('push rifiutato'); } }));
  assert.equal(s.sent.length, 0);
});

test('lo stato viene salvato davvero con git', async () => {
  const root = mkdtempSync(join(tmpdir(), 'git-'));
  const git = (...a) => execFileSync('git', a, { stdio: 'pipe' }).toString();
  git('init', '--bare', join(root, 'remote.git'));
  git('clone', join(root, 'remote.git'), join(root, 'work'));
  const old = process.cwd();
  process.chdir(join(root, 'work'));
  try {
    git('config', 'commit.gpgsign', 'false');
    git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '--allow-empty', '-m', 'inizio');
    git('push', '-u', 'origin', 'HEAD');
    await run({ ...setup(), dir: 'state', sync: gitSync('state') });
    assert.match(git('ls-tree', '-r', '--name-only', '@{u}'), /state\/baton\.json/);
    assert.doesNotMatch(git('ls-tree', '-r', '--name-only', '@{u}'), /run\.lock/);
  } finally { process.chdir(old); }
});

test('rifiuta l\'indirizzo del conto vero', () => {
  assert.throws(() => alpaca({ ALPACA_ENDPOINT: 'https://api.alpaca.markets' }));
});

test('quattro ordini diversi, massimo cinque titoli', async () => {
  const s = setup();
  s.brain = answer(['SPY', 'QQQ', 'IWM', 'AAPL', 'MSFT', 'GLD'].map(x => order(x, 10)));
  await run(s);
  assert.equal(s.sent.length, 5);
});

test('broker giù: fallisce pulita e toglie il lucchetto', async () => {
  const s = setup();
  s.broker.account = async () => { throw new Error('giù'); };
  await assert.rejects(run(s));
  assert.ok(!existsSync(join(s.dir, 'run.lock')));
  assert.ok(s.messages.some(m => m.startsWith('❌')));
});

test('il messaggio finale indica la prossima sveglia', async () => {
  const s = setup();
  await run({ ...s, now: at(21, 40, '2027-01-08') });
  assert.ok(s.messages.at(-1).includes('Prossima sveglia: 2027-01-09 09:00'));
});
