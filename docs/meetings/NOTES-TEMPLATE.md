# The meeting notes template

Every meeting's notes follow this, in this order (Aman, 23 Dec 2026). The instructions to the model are `SYSTEM` in `src/lib/meetings/prompt.ts`; the page is laid out in `src/lib/meetings/notes-page.ts`. Change them together with this file, and raise `PROMPT_VERSION`, or Regenerate returns the old notes.

| Part | What it holds | Length |
|---|---|---|
| Title | "{Meeting} Meeting Notes - Dec 23, 2026" | One line |
| Summary | Where things stand and what happens next, as facts | 1 to 3 sentences, 60 words |
| Takeaways | A heading that states the result, with its date or status, and why | 1 or 2 under 10 minutes, 2 to 4 up to half an hour, 3 to 6 beyond; 1 or 2 bullets each |
| Next steps | The five most important tasks, as checkboxes with owner and date | Up to 5 |
| **Full notes** (closed) | | |
| Action items | Every task someone took on: a verb and the exact thing, clear on its own; owner, date as said | All |
| Decisions | What was agreed; "Tentative:" when it isn't settled | All |
| Open questions | Still unanswered at the end, and what each depends on | All |
| Discussion | Everything else worth keeping, grouped by subject, not by time | About 0.7 points a minute when dense, fewer when thin |

A part with nothing in it is left out. Each point links to its moment in the transcript.

**Wording.** Notes state what is true, wanted, planned or open; they don't retell the conversation. So never "said", "suggested", "mentioned", "discussed", "one participant" or "the team". An idea not accepted yet starts with "Proposed:", a worry with "Concern:". A person appears only as the one who does, owns, wants or needs something.

| Not | But |
|---|---|
| Ravi suggested adding a schedule option for banners. | Proposed: a schedule option, so banners change by themselves for Diwali. |
| It was mentioned that the client has not tested yet. | The client hasn't tested yet and may be away from Dec 24. |
| One participant felt the new vendor is risky. | Concern: the new vendor has never printed at this size. |

**Who said it.** Only real names appear: from an attendee's own channel, a voice profile, "Who is this?", or when the words make it certain. "Speaker 7" never appears; the point is written without a speaker, and a task nobody named took has no owner. The code removes a label that slips through.

**Left out.** Greetings, small talk, sound checks, repeats, side talk that isn't about the work, and remarks on the recording ("the audio is unclear"). A video played in the room is one topic, not a participant.

**The real subject first.** The notes lead with what the meeting was really about, even when its type promised something else. What the type's template looks for and the meeting doesn't have ("no blockers") is left out; only when nothing of it came up does the summary end with one short sentence saying so.

**Where it comes from.** Claude's meeting notes: result headings, Next steps, everything else under "Full notes". Wispr Flow's Notetaker: the short overview first, sections by subject, no small talk; a decision states what was approved, not that it was talked about. Notion's AI meeting notes: facts as bullets under each subject, "Proposed" for ideas, tasks with the full detail.
