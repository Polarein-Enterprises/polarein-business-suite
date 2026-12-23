# Automations: owner and admin steps

## GitHub (AU-8)

**The GitHub App** (created once, by the server's owner):

- Callback URL `{APP_URL}/api/connectors/github/callback`, with **Request user authorization during installation** on.
- Webhook URL `{APP_URL}/api/connectors/github/webhook`, with a secret. Events: Pull request.
- Permissions: Repository ▸ Metadata (read), Pull requests (read); Organisation ▸ Members (read). Members lets PBS check that whoever connects an organisation's account administers it.
- In the server `.env`: `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_WEBHOOK_SECRET`.

**Which rows a merge moves:** rows with the pull request's address in a link or text column; and rows named by ID (such as PAY-7) in the branch or title, if the pull request's author can write to the repository. At most 5 rows a merge.

**A merge that was missed** (server restarting, or too many at once): GitHub doesn't send it again by itself. In GitHub, open the app's settings ▸ Advanced ▸ Recent deliveries, choose the delivery and press **Redeliver**. A row is moved once per pull request, so redelivering is safe.

## Tally (AU-7)

Set up in Settings ▸ Connectors, then on the Tally computer: `connectors/tally-agent/README.md`.

**Payments held back:** when more than half of the open bills would be marked paid within a day, nothing is changed and the admins are told. If the payments are real, open Settings ▸ Connectors ▸ TallyPrime ▸ Set up and save; the next sync applies them.
