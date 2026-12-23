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
| `processing` | upload could not be read, or transcription failed | `failed` | - | The audio is kept; Try again. |

Rules
- The join link shows on the meeting page in every state except `cancelled` (Join and Copy link beside the title). The list shows Join while live and, for a planned meeting, from 15 minutes before until it ends.
- A `not_recorded` meeting shows the link, Start recording and My notes. No Summary section, no "Notes type".
- Notes format is Auto (from the meeting type). Another format is offered once in the page's ... menu as "Notes format...". Regenerate shows only after a summary exists; the summary after Stop is automatic.
- A person can record one meeting at a time.

Audio is not kept
- Fixed behaviour, no setting. Stop uploads the pieces; finalize joins them, repairs gaps, separates the voices over the whole mic file (and the call channel when there is one), relabels every line, matches voice profiles, finalizes the transcript, and then deletes every audio file of the recording (both channels, an upload, the safety copy) and marks it removed (`delete_status = deleted`, `audio_deleted_at` set). Only the transcript, with speaker labels, stays. Audio is deleted only after transcription succeeded: a failed one keeps every file until Try again works or someone deletes it, and it is named (age, size) in the reminder to the owner and admins. Nothing uses the audio afterwards: no later repair, no playback, no download.
- Pieces that reach the server late are added as long as the recording is not finished. A refused piece stays on the device, which offers it as a file to upload.
- With an AI key, each line is tidied just before the notes (the engine's words stay under "edited").
- With live transcript on, lines on the recorder's mic are "us" while the meeting runs. After finalize the owner's own voice (voice profile match) stays "us" and the other voices on that mic are "Speaker 1", "Speaker 2" (labels `mic_1`, `mic_2`), named after a person when a voice profile matches. A speaker can be renamed on the Transcript tab (click the name; it applies to every line of that voice).
- Recordings made before this rule keep their files until their retention date or a manual delete; their player and retention controls show as before.
- Voice profiles keep their embeddings, never audio.

## Transcribe automatically (18 Dec)

A meeting scheduled with "Transcribe automatically" (`options.autoTranscribe`) starts by itself; setting it is the owner's consent for that meeting (MT-18's "never without a click" applies to every other meeting). Order: (1) the Polarein Notetaker is sent a minute early (the setting alone asks for it unless the meeting's own notetaker switch is off); (2) if no bot is expected, or it has not joined 60 s after the start, the owner's open PBS tab records the microphone with no click (`RecordPrompt`, `/api/meetings/prompts` `auto`; mic permission must already be granted, a notice asks for it 10 minutes before). The meeting stops when the bot reports the call ended, not at the planned end; the existing max-length and silent-heartbeat checks stay as the backstop. The mic fallback cannot see the call end: the owner stops it, or the backstop does. Stopping queues the notes as a normal Stop does, and the owner gets an in-app notice.
