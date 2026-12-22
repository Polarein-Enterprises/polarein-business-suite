# Polarein Tally agent

Brings ledgers, outstanding bills and receipts from TallyPrime into the tables chosen in Polarein. It reads only; nothing is written into Tally.

1. In TallyPrime, turn on the XML port (F1 ▸ Settings ▸ Advanced Configuration), 9000 by default, and keep the company open.
2. Install Node.js 18 or newer.
3. In Polarein, Settings ▸ Connectors ▸ Tally: choose the company, the tables and how often. Copy the token (shown once).
4. Put `agent.mjs` in a folder with a `config.json` that only you can read:

   ```json
   { "server": "https://your.polarein.address", "token": "paste it here", "tally": "http://127.0.0.1:9000" }
   ```
5. Run `node agent.mjs`, or schedule `node agent.mjs --once` with Windows Task Scheduler.

Only parties under Sundry Debtors and Sundry Creditors are sent. Updating: replace `agent.mjs`; it never updates itself.
