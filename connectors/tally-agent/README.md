# Polarein Tally agent

Brings ledgers, outstanding bills and receipts from TallyPrime into the tables chosen in Polarein. It reads only; nothing is written into Tally.

1. In TallyPrime, turn on the XML port (F1 ▸ Settings ▸ Advanced Configuration), 9000 by default, and keep the company open.
2. Install Node.js 18 or newer.
3. In Polarein, Settings ▸ Connectors ▸ Tally: choose the company, the tables and how often. Copy the token (shown once).
4. Put `agent.mjs` in a folder with a `config.json` that only you can read:

   ```json
   { "server": "https://your.polarein.address", "token": "paste it here", "tally": "http://127.0.0.1:9000" }
   ```
5. Run `node agent.mjs setup` once. It lists the company's ledger groups (Sundry Debtors and Sundry Creditors ticked), then the names of the ledgers that would be sent. Nothing is sent until you type SEND.
6. Run `node agent.mjs`, or schedule `node agent.mjs --once` with Windows Task Scheduler.

A ledger is sent only if its own group is ticked in setup and also listed under Settings ▸ Connectors ▸ Tally. A sub-group has to be ticked itself. Anything that reads like salaries or staff is never sent. After changing the groups or the company, run setup again. Updating: replace `agent.mjs`; it never updates itself.

Receipts of the last 90 days are read at every run. An amount the agent can't read is not sent: the row keeps its old amount and the log says how many. A bill is marked paid only when Tally's answer for that party was complete. If more than half of the open bills would be marked paid within a day, Polarein holds them back and tells the admins; save the Tally setup to let them through.

Behind a proxy: Node ignores the Windows proxy setting. Set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` (Node 24, or 22.21 and newer), and `NODE_EXTRA_CA_CERTS` if the proxy has its own certificate.
