# 7.9: owner's steps

Nothing here is switched on yet, and none of it has been tried with a real account. Test each service with rows named "ZZ …" before real data.

## Before any of them

1. Apply `docs/migrations/7.9-tables.sql` and `7.9-automations.sql` (after a backup), and restart web and collab.
2. `APP_URL` in the server's `.env` must be the public **https** address of PBS. Slack, GitHub, Meta and the phone providers call it, and `localhost` won't do. Below, `{APP_URL}` means that address.
3. Connect each service in **Settings ▸ Connectors** (owners and admins). A secret or address shown after connecting is shown once: copy it then.

## Slack

- **Account:** a Slack workspace where you may install apps.
- **At api.slack.com/apps:** create an app. Under OAuth & Permissions add the redirect URL `{APP_URL}/api/connectors/slack/callback` and the bot permissions `chat:write`, `chat:write.public`, `im:write`, `users:read`, `users:read.email`, `channels:read`.
- **`.env`:** `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`.
- **Cost, approval:** the free plan allows 10 installed apps ([Slack's page](https://slack.com/help/articles/27204752526611-Feature-limitations-on-the-free-version-of-Slack)). Your workspace may require an admin to approve the install.
- **In PBS:** Connectors ▸ Slack ▸ Connect. People are matched by email address.
- **Test:** on a ZZ table make an alert "a field changes to …" that tells you by Slack; change the field. Make a second one that posts to a test channel. Then Disconnect, fire it again: it should arrive in the Inbox and the rule's log should say why.

## GitHub

- **Account:** a GitHub account or organisation that you administer.
- **Create a GitHub App** (once, on the server owner's account): GitHub ▸ Settings ▸ Developer settings ▸ GitHub Apps.
  - Callback URL `{APP_URL}/api/connectors/github/callback`, with **Request user authorization (OAuth) during installation** on.
  - Webhook URL `{APP_URL}/api/connectors/github/webhook`, with a secret. Subscribe to **Pull request**.
  - Permissions: Repository ▸ Metadata (read), Pull requests (read). Organisation ▸ Members (read).
  - If other organisations on this server are to install it, allow installation on any account.
- **`.env`:** `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY` (the PEM with `\n` for line breaks, or base64), `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_WEBHOOK_SECRET`.
- **Cost, approval:** no charge for the app was found. For an organisation, its owner approves the install.
- **In PBS:** Connectors ▸ GitHub ▸ Connect, then choose for each table the status column and the value a merge sets.
- **Test:** a ZZ table with an ID column (prefix ZZ) and a status column; a test repository; merge a pull request with `ZZ-1` in its branch name. The row moves and its history names GitHub.
- **Which rows move:** rows with the pull request's address in a link or text column; and rows named by ID in the branch or title, if the author can write to the repository. At most 5 a merge.
- **A merge that was missed** (server restarting, or too many at once) is not sent again by itself: in the app's settings ▸ Advanced ▸ Recent deliveries, press **Redeliver**. A row moves once per pull request, so this is safe.

## TallyPrime

- **Account:** your TallyPrime, on the computer where it runs (or TallyPrime Cloud Access), and Node on that computer.
- **In TallyPrime:** F1 (Help) ▸ Settings ▸ Advanced Configuration: enable the HTTP server, port 9000 ([Tally's page](https://help.tallysolutions.com/xml-integration/); the menu may differ by release). The company must be open while the agent runs. Keep port 9000 closed to the internet: it has no password.
- **`.env`:** none.
- **Cost:** your Tally licence. Tally's page on XML states no extra charge or licence; confirm with your Tally partner.
- **In PBS:** Connectors ▸ TallyPrime: company name exactly as in Tally, how often, ledger groups, and for ledgers, bills and receipts a table with a text column for Tally's key. Copy the server address and token.
- **On the Tally computer:** follow `connectors/tally-agent/README.md`: `node agent.mjs setup` (tick the groups, read the names, type SEND), then `node agent.mjs`.
- **Test:** use a ZZ company in Tally with a ZZ customer, one bill and one receipt, and ZZ tables. Check the amounts and their sign against Tally before trusting them. Pay the bill: it goes to 0. Cancel the receipt: it goes to 0.
- **Amounts held back:** when more than half of a table's amounts would go to 0 within a day, those rows are not changed and the admins are told. If the changes are real, open Connectors ▸ TallyPrime ▸ Set up, tick the box that says how many amounts would become 0, and save; the next sync applies them. Saving without the tick changes nothing about them.

## Exotel

- **Account:** an Exotel account with KYC done and a virtual number with call recording.
- **In Exotel:** set the recorded-line announcement on the call flow. Add a **Passthru** applet after the call that calls the address PBS gives you. Take the Account SID, API key and token from API settings; note your region (Singapore or Mumbai).
- **`.env`:** none; the keys are typed into PBS.
- **Cost:** prepaid plans; current prices are on [exotel.com/pricing](https://exotel.com/pricing/) and were not confirmed from Exotel's own pages.
- **In PBS:** Connectors ▸ Exotel: keys, the clients table and its phone column, and confirm the announcement. PBS tries the keys before saving.
- **Test:** a ZZ client row with your own mobile number; call the Exotel number and talk for a minute. Within a few minutes a "Phone call" meeting should appear, linked to the row. Check that "Us" and "Them" are the right way round; this is the least certain part.

## Knowlarity

- **Account:** a Knowlarity SuperReceptionist account with KYC done.
- **In Knowlarity:** set the announcement, and add an end-of-call webhook ("Post Call Hook") to the address PBS gives you. Take the API key and the authorization key.
- **`.env`:** none.
- **Cost, approval:** ask Knowlarity; no current price or API page of theirs was found.
- **In PBS:** Connectors ▸ Knowlarity, as for Exotel. PBS can't try these keys when you save.
- **Test:** as for Exotel. **Built from a 2013 guide** ([copy](http://3.imimg.com/data3/ER/OU/MY-2/knowlarity-sr-integration-guide-jan-2013.pdf)): ask Knowlarity for the current fields and compare before relying on it. Recordings are taken only from a knowlarity.com address.

## WhatsApp Business

- **Account:** a Meta developer account, a business portfolio, a WhatsApp Business account and a business number (not a personal one).
- **At developers.facebook.com:** create an app with the WhatsApp product. Make a system user, give it the app and the WhatsApp account, and generate a token with `whatsapp_business_messaging` and `whatsapp_business_management`. Note the phone number ID (API Setup) and the app secret (App settings ▸ Basic).
- **`.env`:** none; typed into PBS.
- **The token and its expiry:** PBS uses the token once, when you connect, to check that it can read the number, and does not keep it. Messages arrive signed with the app secret, so **an expired token does not stop them**; you need a valid one again only if you disconnect and connect anew. Meta offers both kinds ([system user tokens](https://developers.facebook.com/docs/business-management-apis/system-users/install-apps-and-generate-tokens)): non-expiring ones, and expiring ones "valid for 60 days" that some businesses must use. Its WhatsApp [get-started page](https://developers.facebook.com/docs/whatsapp/business-management-api/get-started) shows the 60-day choice. Either works here.
- **Cost, approval:** receiving is free; Meta charges for messages a business sends ([pricing](https://developers.facebook.com/docs/whatsapp/pricing)) and PBS sends none. Meta may ask for business verification and a privacy policy address before the app goes live.
- **In PBS:** Connectors ▸ WhatsApp Business: the number ID, token, app secret, the clients table, its phone column and an opt-in checkbox column. PBS shows an address and a verify token.
- **Back in the Meta app:** WhatsApp ▸ Configuration: paste the address and verify token, then subscribe to **messages**.
- **Test:** a ZZ client row with your number, opt-in unticked: send a message to the business number, nothing appears. Tick it, send again: it appears under "WhatsApp" on the row's page.

## Webhooks

- **Outgoing:** Connectors ▸ New webhook: an https address, tables and events. Copy the secret. Each call carries `Polarein-Signature: t=<seconds>,v1=<HMAC-SHA256 of "t.body">` and `Polarein-Event-Id`. **Test:** Send test, then change a ZZ row and read the log. After a day of failed retries it pauses and admins are told.
- **Incoming:** choose a table, the fields to fill and the column that finds an existing row. PBS gives an address and a secret. The sender signs the body the same way (at most 64 KB, within 5 minutes) and should send its own `Polarein-Event-Id`. **Test:** a signed call with ZZ data writes a row; the same call again changes nothing; a wrong secret is refused and logged.
