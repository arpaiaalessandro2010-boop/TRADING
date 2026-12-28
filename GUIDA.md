# Trader in paper trading, senza abbonamento e senza computer acceso

| Guida originale | Qui |
|---|---|
| Claude Code (abbonamento) | Gemini API, piano gratuito |
| PC o server acceso | GitHub Actions |
| `bun run schedule` | cron-job.org, che avvia GitHub agli orari giusti |
| `secrets.ts` | GitHub Secrets |

Ti servono solo un browser e Telegram.

## 1. Chiavi

Segnati cinque valori, senza mandarli a nessuno.

- **Alpaca** (app.alpaca.markets): passa a **Paper Trading**, API Keys, Generate → `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY`.
- **Telegram**: @BotFather, `/newbot` → `TELEGRAM_BOT_TOKEN`. Scrivi "ciao" al tuo bot, apri `https://api.telegram.org/bot<TOKEN>/getUpdates` e copia il numero in `"chat":{"id":` → `TELEGRAM_CHAT_ID`.
- **Gemini** (aistudio.google.com): Get API key, senza attivare la fatturazione → `GEMINI_API_KEY`. Nel piano gratuito Google può usare i dati inviati per migliorare i suoi prodotti.

## 2. GitHub

1. Crea un account e un repository **privato**, per esempio `trader`, con un README.
2. Carica il contenuto dello zip (**Add file → Upload files**), mantenendo le cartelle `src` e `test`.
3. La cartella `.github` è nascosta e spesso non si carica: usa **Add file → Create new file**, scrivi come nome `.github/workflows/trader.yml` e incolla il contenuto del file.
4. **Settings → Secrets and variables → Actions → New repository secret**: inserisci i cinque valori con i nomi esatti qui sopra.

## 3. Prove

1. **Actions → trader → Run workflow**, modo `prova`. Deve diventare verde e arrivarti "Prova riuscita" su Telegram.
2. Poi modo `vero` con `forza` attivo (dopo le 9:00). Controlla Alpaca, Gemini e Telegram veri. A mercato chiuso non manda ordini. Se hai forzato una sveglia delle 15:40 o successive, sono ordini veri sul conto demo.

## 4. La sveglia

**Token GitHub**: foto profilo → Settings → Developer settings → Fine-grained tokens → Generate. Repository access: **solo** `trader`. Permissions: **Actions → Read and write**. Annota la scadenza: quando scade, le sveglie si fermano.

**cron-job.org**: crea un account e quattro job, fuso **Europe/Rome**:

| Orario | Giorni | Crontab |
|---|---|---|
| 09:00 | tutti | `0 9 * * *` |
| 15:40 | lun-ven | `40 15 * * 1-5` |
| 18:30 | lun-ven | `30 18 * * 1-5` |
| 21:40 | lun-ven | `40 21 * * 1-5` |

Per tutti:

- URL: `https://api.github.com/repos/TUO-UTENTE/trader/actions/workflows/trader.yml/dispatches`
- Metodo: `POST`
- Header: `Authorization: Bearer IL_TUO_TOKEN` e `Accept: application/vnd.github+json`
- Body: `{"ref":"main"}`
- Attiva la notifica in caso di errore.

Premi "test run": la risposta attesa è 204 (o comunque 2xx).

## Cosa è diverso dall'originale

- Il modello è un altro: decisioni e testi saranno diversi. Riceve conto e ultimi prezzi, **non notizie né grafici**.
- Non c'è la pagina di stato sulla porta 8787. Lo storico è in `state/history/` e nei messaggi Telegram.
- La pagella della domenica non è programmata.
- Nelle settimane in cui l'ora legale USA ed europea non coincidono, la borsa apre alle 14:30 italiane: le sveglie restano agli stessi orari.
- Se Gemini risponde con errore 404 o 429, il modello o i limiti gratuiti sono cambiati. Controlla in AI Studio e aggiungi `GEMINI_MODEL` nella sezione `env` del workflow.
- GitHub Free include 2.000 minuti al mese per i repository privati; qui ne servono indicativamente un centinaio.
- Non cambiare l'indirizzo paper di Alpaca. Questo non è un consiglio finanziario.
