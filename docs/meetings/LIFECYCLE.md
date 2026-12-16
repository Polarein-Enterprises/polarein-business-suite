# Meeting lifecycle (one for every meeting)

States: `scheduled` -> live (`recording` / `paused`) -> stopped (`processing`) -> `ready`. Also `not_recorded`, `cancelled`, `failed`.
Tests: `src/server/meetings/lifecycle.db.test.ts`, `src/components/meetings/live/capture.test.ts`.

| From | Event | To | started_at / ended_at | Notes |
|---|---|---|---|---|
| (new) Online, Start now | Start click: mic asked, meeting + link made, call tab opened from the click | `recording` | started set | Mic records at once. No picker. |
| (new) In person | Start click: mic asked | `recording` | started set | Mic only, no link. |
| (new) Notes only | chosen in the dialog | `not_recorded` | both empty | No recording, never a summary. |
| (new) Upload | file sent | `processing` | set when the file is read | ends `ready`, or `failed` (reason shown). |
| (new) Schedule for later | Schedule | `scheduled` | empty | Link on page and list until it ends. |
| `scheduled` / `not_recorded` | Start recording | `recording` | started set (kept if set), ended cleared | Same flow as Start now. |
| `scheduled` | Cancel (owner) | `cancelled` | empty | Only while planned. |
| `recording` | Add call audio: picker cancelled | `recording` | - | Nothing is sent to the server. Short note; mic keeps going. |
| `recording` | Add call audio: share has no sound (Window / Entire screen) | `recording` | - | Same; Chrome only gives sound for a Chrome tab. |
| `recording` | Microphone denied or lost | `recording` | - | Start: nothing is created, retry. Later: "Reconnect microphone". |
| `recording` <-> `paused` | Pause / Resume | same | - | |
| `recording` / `paused` | Stop by the person, or heartbeat lost 10 min, paused 30 min, length limit, **with recorded audio or transcript lines** | `processing` | ended set | Transcript kept. `stopped_reason` says why. |
| `recording` / `paused` | Same, **with nothing recorded** | `not_recorded` | ended set | Link kept. No summary queued, no "Summary failed". Recording and transcript rows removed. |
| `processing` | transcript final | `ready` | - | Summary and notes follow. `ready` always has a recording or transcript. |
| `processing` | upload could not be read | `failed` | - | |

Rules
- The join link shows on the meeting page in every state except `cancelled` (Join and Copy link beside the title). The list shows Join while live and, for a planned meeting, from 15 minutes before until it ends.
- A `not_recorded` meeting shows the link, Start recording and My notes. No Summary section, no "Notes type".
- Notes format is Auto (from the meeting type). Another format is offered once in the page's ... menu as "Notes format...". Regenerate shows only after a summary exists; the summary after Stop is automatic.
- A person can record one meeting at a time.
