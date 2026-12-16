# Meeting providers: audit and gaps

Status as of 16 Dec 2026 (branch 7.3). Written before the build, updated after it. No real key has been used anywhere; every provider call in the tests goes to a stub.

## What existed before this change

| Provider | Real API? | Admin keys in Settings | Per-person Connect | Create | Update / cancel |
|---|---|---|---|---|---|
| Google Meet | Yes (Calendar events, Meet spaces) | Client ID and secret | Google OAuth | Yes | Yes (PATCH, DELETE, event state pull) |
| Microsoft Teams | Yes (Graph onlineMeetings) | Tenant, client ID, secret | Optional Microsoft OAuth | Yes | Update yes; cancel only stops using the link (Graph has no delete) |
| Zoom | Yes (Server-to-Server OAuth, users/{email}/meetings) | Account ID, client ID, secret | None (org app) | Yes | Yes |
| Jitsi | Link only (random room) | Optional server address | None | Yes | Nothing to sync |
| Webex | Not supported | - | - | - | - |
| Other / pasted link | Enum value existed, no adapter, no UI | - | - | - | - |

## Gaps found, and what was done

| Gap | Resolution |
|---|---|
| No Webex | Added: integration OAuth (client ID and secret in Settings, each person connects), `POST /v1/meetings`, `PUT`, `DELETE`. No invitees are sent; `sendEmail=false`. |
| No "Other link" | Added: any `https://` link pasted in the dialog; stored as the join link. Nothing to sync. |
| Jitsi had no JWT for self-hosted | Added optional app ID and app secret (sealed). Links carry an HS256 token valid until 2 hours after the meeting. |
| No per-provider on/off | Added a switch per provider (stored in the provider's credential row; keys are kept while off). Off hides it from every picker and refuses a link. |
| Per-user default was per browser | Now `meetings.platform` on the person's account, falling back to the organisation default (Settings, Keys & connections). |
| Test button missing for Jitsi, Webex | Jitsi: the server answers. Webex: the person's own connection answers `people/me`. |
| Zoom user OAuth | Not built. One Server-to-Server app covers creating for any user in the account; per-person Zoom sign-in adds nothing the app cannot do. |
| Meeting kinds | Schedule now offers Video call, In person (room or address) and Phone (dial-in number and PIN). Start now stays an instant video or in-person meeting. |
| No repeat | Daily, weekly, monthly, every N, 2 to 26 meetings. PBS makes each occurrence its own planned meeting (and its own provider meeting). Provider-side recurrence (Google RRULE, Zoom type 8, Webex recurrence) is not used. |
| No waiting room / reminder / transcribe-prompt options | Waiting room goes to Zoom, Teams and Webex. Reminder: an Inbox reminder to everyone with an account on the meeting (the 60-second loop in the collab process). "Ask me to start transcribing": the existing record pop-up appears for that meeting even when the person has the general setting off; consent is still asked. |
| .ics invitation | Already there as the opt-in "Email invitation" on the meeting page (only when Email is set to SMTP or Log). The dial-in number is now in it. Nothing is ever emailed on its own. |
| Time zone | The Schedule dialog now has a time zone picker (default: the organisation's). |
| All-day / blocked time | Not built: the 7.4 calendar tables do not exist yet, so there is nothing to block. |

## Where it lives

- Provider list and fields: `src/lib/integrations.ts`. Adapters: `src/server/meetings/platforms.ts`. Link creation and failure messages: `src/server/meetings/link.ts`. Provider sync on edit and cancel: `src/server/meetings/calendar.ts`.
- Options and repeat maths: `src/lib/meetings/options.ts`. Stored in `meetings.options` (migration `docs/migrations/7.3-g-providers.sql`).
- Settings screen: `src/components/settings/KeysConnections.tsx`. Dialogs: `src/components/meetings/start/`.
