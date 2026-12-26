# The meeting notes template

Every meeting's notes follow this, in this order (Aman, 23 Dec 2026). The instructions to the model are `SYSTEM` in `src/lib/meetings/prompt.ts`; the page is laid out in `src/lib/meetings/notes-page.ts`. Change them together with this file, and raise `PROMPT_VERSION`, or Regenerate returns the old notes.

| Part | What it holds | Length |
|---|---|---|
| Summary | Where things stand and what happens next, as facts | 1 to 3 sentences, 50 words |
| Key points | The result in bold (3 to 9 words), then one sentence with the why, the number or the date | 1 or 2 under 10 minutes, 2 to 4 up to half an hour, 3 to 6 beyond |
| Action items | Every task someone took on, once: a verb and the exact thing, owner, date as said; under it, quieter, what the owner needs to know | All |
| Decisions | What was chosen or changed in this meeting, with the reason; "Tentative:" when it is only for now. Not: terms settled earlier, facts, refused ideas, matters left for later | All; often none |
| Open questions | Still unanswered at the end, and what each depends on | All |
| Discussion | An outline: a heading per subject that states the outcome, points of up to 18 words, details as sub-points (at most 5) | About 0.7 points a minute when dense, fewer when thin |

A part with nothing in it is left out. Each point links to its moment in the transcript. The page doesn't repeat the meeting's title; the copied and downloaded files start with it.

**Wording.** Notes state what is true, wanted, planned or open; they don't retell the conversation. So never "said", "suggested", "mentioned", "discussed", "one participant" or "the team". An idea not accepted yet starts with "Proposed:", a worry with "Concern:". A person appears only as the one who does, owns, wants or needs something.

| Not | But |
|---|---|
| Ravi suggested adding a schedule option for banners. | Proposed: a schedule option, so banners change by themselves for Diwali. |
| It was mentioned that the client has not tested yet. | The client hasn't tested yet and may be away from Dec 24. |
| One participant felt the new vendor is risky. | Concern: the new vendor has never printed at this size. |

**Who said it.** Only real names appear: from an attendee's own channel, a voice profile, "Who is this?", or when the words make it certain. "Speaker 7" never appears; the point is written without a speaker, and a task nobody named took has no owner. The code removes a label that slips through.

**Misheard words.** The speech engine writes sounds, so "8 GB" can arrive as "aath jagah" (eight places). The model must test that a word makes sense where it stands, look for the word that sounds like it and does, and otherwise leave the detail out. It is given the names likely to come up (attendees, the organisation, the meeting's client) and the words people corrected by hand before. Correct a name once, in the notes or the transcript, and later meetings of the same people know it.

**The check.** Before the notes are saved, a fixed check (`verifyNotes` in `src/lib/meetings/verify.ts`, no AI) compares the model's answer with the transcript and the typed notes. It only removes or marks; when it is not sure, it leaves the answer alone.

| What | The check does |
|---|---|
| A deadline | Works the date out again from the spoken words ("Friday", "kal tak", "शुक्रवार तक", "25 December", "in 3 days", "month end") and the meeting's own day in the organisation's time zone. A different date from the model is replaced. Words with two readings ("next Friday", "Friday" said on a Friday, "next week") keep the model's date. So does every phrase the check reads only in part: a range ("in 3-4 days", "do teen din mein", "15-20 tarikh"), a part of a month ("1st week of February", "end of January", "mid Jan"), "10/1" (10 January or 1 October), and a day with a number, month or "week" left beside it. A time of day is no date: "5-6 pm" is ignored and "Friday 5pm" is Friday. |
| A date with nothing behind it | Dropped when the task has no spoken deadline and the lines it cites, and the typed notes, hold no word of time (a month, "after two days", "Q1" and "a couple of days" are words of time). A date before the meeting's day is dropped unless the words point back ("was due on Dec 20"). |
| A spoken deadline nobody spoke | Words and date are both dropped when the day's word is nowhere in the transcript or notes and no cited line means the same day. Kept when the words are in one script and the talk mostly in the other, or the words are only a number and the lines speak of time. |
| An owner | Must be an attendee, a named speaker, or a name in the transcript or notes; close spellings (Kashif, Kasif) and the same name in Devanagari count (Krishna and कृष्ण, Sunny and सनी; a name of one consonant, like Isha, cannot be compared across scripts and stays). Otherwise the task has no owner. "Everyone" stays. |
| A figure | Money, a percentage, lakh or crore, a clock time, or a number of three digits or more (no year) that is nowhere in the transcript or notes gets " (check the figure)" at the end of its line, once. "1,50,000", "1.5 lakh", "dedh lakh", "one and a half lakh" and "150k" are the same number; Hindi number words up to 99 are read in both scripts, and "98765 43210" is one number. When the talk has a word the check cannot read straight before "percent" or before "lakh", "thousand" and the like, percentages, or numbers of that size and more, are not marked. Estimates ("~", "about") and small counts are not checked, so a figure the notes worked out themselves (a difference, a total) can be marked though it is right. |

It does not judge the wording, whether a task was really taken on, or which line is cited; the log holds only how many changes of each kind were made. "(unverified)" on a task or decision with no cited line is separate and unchanged. How the notes are scored against reference answers: `docs/meetings/EVAL.md`.

**Left out.** Greetings, small talk, sound checks, repeats, side talk that isn't about the work, and remarks on the recording ("the audio is unclear"). A video played in the room is one topic, not a participant.

**The real subject first.** The notes lead with what the meeting was really about, even when its type promised something else. What the type's template looks for and the meeting doesn't have ("no blockers") is left out; only when nothing of it came up does the summary end with one short sentence saying so.

**On the page.** Lines are at most 43 times the font size wide (about 75 characters) with a line height of at least 1.6, whatever the reader's own line height is. More space comes before a heading than after it. Bold is only for the leading words. The styles are `.pbs-notes` in `src/app/globals.css`.

**The writing.** The default is Handwritten: section headings in a brush pen (Kaushan Script, Amita for Hindi) with a pen stroke under them, subheadings in a neat print hand (Playpen Sans Deva), the text in a ballpoint hand (Kalam). Whatever font is chosen, the headings never have the subheadings' font (`notesFaces` in `src/lib/page-fonts.ts`; a test checks every font). Each person picks the font in Settings ▸ Organisation ▸ Meetings ▸ Your notes; the meeting's ••• menu has a link there.

**By email.** Share ▸ Email the notes sends the notes in the sender's chosen font. Mail programs drop web fonts, so the browser draws the notes as pictures (`src/lib/meetings/notes-image.ts`) with the same words as alt text and a plain text part; Preview shows the exact pictures. The mail has a link to the meeting's page and goes only to people who can open it, from the sender's own Gmail (`src/server/meetings/notes-mail.ts`).

**Exports.** PDF, Word and Markdown hold the notes only. The first export asks once whether to add the transcript; the answer is the switch "Export the transcript with the notes" in the same settings.

**Where it comes from.** Claude's meeting notes: results first. Wispr Flow's Notetaker: a short overview, sections by subject, no small talk. Notion's AI meeting notes: facts as bullets under each subject, tasks with the full detail. Outline note-taking: main points at the left, details indented.
