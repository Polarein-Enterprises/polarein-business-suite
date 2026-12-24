# Our own notetaker, without Vexa (24 Dec 2026)

Aman, 24 Dec: replace Vexa completely, build it ourselves from scratch, "it must be in MBs, not in GBs". Apex (speech) and Claude (notes) stay. A figure is called measured only where somebody measured it.

## Where it stands (24 Dec 2026)

**The Meet notetaker is built** (`server/notetaker`; how to run it: `ADMIN.md`). Tried in our own test room with a second browser that played a recorded meeting:

| Question of the trial | Answer |
|---|---|
| Does Google let it in? | As a guest: no, 5 of 5 refused before it could knock. Signed in: yes, about 6 seconds after it was sent |
| Memory of one call | About 350 MB for the whole container, 560 MB at most while joining. Two people in the call, one with video |
| Sound | Apex hears the same words as in the original, but for single words |
| Who speaks | Right, from Meet's own data. Tried with one speaker |
| Chat | Read with name and time, and written |
| PBS | Planned meeting, join, recording, transcript, deletion: went through by itself, on a test database |

**Not tried:** a real meeting, several people speaking, calls hosted by others, the waiting room, a long call, notes from a chat line with Claude.

**Aman, 24 Dec:** his own Google account for now, one of its own later. No Zoom and Teams for now. What people write in the chat must be used.

**Different from the plan below:** Meet decodes the voices itself, so the sound is taken where Meet plays it. The browser is driven through a pipe, not a port. One browser serves several calls, a tab each. It runs in a container of its own, away from PBS's data and keys. Meet's "Audio Only" setting is not used yet; it would save memory in calls with many cameras. When it breaks off, PBS offers Retry; it does not come back by itself.

## In short

- **Meet:** our own small program opens the call in a tiny browser, takes only the sound, and sends it straight to PBS. Goal: under 500 MB per call and nothing between calls. Vexa: 1.5 to 2 GB per call and about 2 GB for its services.
- **Zoom:** no browser at all. Zoom sends the sound itself.
- **Teams:** the same small browser as for Meet, after Meet works.
- **First step:** a trial with one real call. It answers the two things nobody has published: how much memory a sound-only call needs, and whether Google lets an openly automated browser in.

## How notetakers get into a call

| Way | Who does it | Memory on our server | Why (not) |
|---|---|---|---|
| Browser that joins as a person | Vexa, [Attendee](https://github.com/attendee-labs/attendee), [joinly](https://github.com/joinly-ai/joinly), [Recall.ai](https://www.recall.ai/blog/how-i-built-an-in-house-google-meet-bot) | hundreds of MB to 2 GB | Works in calls others host. **Our choice for Meet and Teams** |
| Sound sent by the platform | [Zoom RTMS](https://developers.zoom.us/docs/rtms/) | tens of MB (our estimate) | **Our choice for Zoom.** Google closes its own version, the Meet Media API, on [15 January 2027](https://developers.google.com/workspace/meet/release-notes) |
| Recording by the platform, fetched after the call | [Meet REST API](https://developers.google.com/workspace/meet/api/guides/meeting-spaces-configuration), Teams Graph | none | Only calls we host; automatic start needs [Business Plus](https://knowledge.workspace.google.com/admin/meet/compare-meet-features-across-google-workspace-editions). A good backup |
| Dialling in by phone | phone services | a few MB | One mixed phone line, no names; India numbers only with [paid Global Dialing](https://support.google.com/meet/answer/9683440?hl=en) |
| No bot: a person's own computer records | PBS "Add call audio", bot-free apps | none | Only when one of us is in the call. A Chrome extension of our own would do it with [one click on the call's tab](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) and no tab picker: **the backup if Google refuses our bot** |
| Speaking Google's private protocol without a browser | nobody we found | least | **No.** It means getting past Google's checks, and breaks with every change |

## What Vexa does, and what we drop

Read in its source, version on the Mac.

| Vexa | Ours |
|---|---|
| Gateway, meeting service, admin service, runtime, database, file storage, Redis, running all day | None. PBS starts one process when a call is due |
| Full Chromium through Playwright, in a virtual full-HD screen with a window manager | `chromium-headless-shell`: no screen at all. Debian keeps it up to date for Intel and ARM ([56 MB to download, 212 MB on disk](https://packages.debian.org/bookworm/chromium-headless-shell)), so it runs on the Mac without translation |
| Sound server for a voice we don't use | None |
| Receives everyone's video | Meet's own setting ["Audio Only"](https://support.google.com/meet/answer/9302964?hl=en&co=GENIE.Platform%3DDesktop) |
| Playwright library | Node's own WebSocket to the browser's control port |
| Recording goes to its storage, then to PBS, then is deleted; a second copy for tests | Written once, into PBS's own recording folder, deleted with the audio |
| Names from the tile that lights up on the page | Names from the call itself (which person each bit of sound came from), the tile as a second source |
| Hides that the browser is automated, replays recorded mouse movements | **We don't do this.** The bot has its own Polarein Google account and says what it is |

Vexa's own notes say Google refused 48 to 64% of its knocks as a guest, so it asks up to 10 times. The account of our own is meant to end that; the trial has to show it.

## How ours works

1. **Start.** The meetings worker sees a call is due (as today) and starts one process for it. The rest of PBS keeps talking to it through the same small interface (`BotAdapter` in `notetaker-bot.ts`), so the meeting page, settings, Retry and consent text stay as they are.
2. **Join.** It opens the link with the saved sign-in, microphone and camera off, and asks to be let in if Meet wants that. Every step reports its state: joining, waiting, in the call, refused and why.
3. **Record.** All voices are mixed into one Opus stream inside the page and written to disk every second. About 11 MB an hour. If the process dies, at most a second or two is lost, and it joins again.
4. **Who speaks.** Beside the sound: a list of who spoke from when to when, by their name in the call.
5. **While it runs,** PBS already transcribes in the background (`SCALING.md`). With the sound arriving straight on its disk, that needs no download any more.
6. **Watch.** Silence although people speak, a frozen page, or no sound at all: it says so on the meeting page and joins again, instead of finding out after the call.
7. **Leave.** Stop in PBS, the host ends the call, everybody else has left, or 10 minutes without sound. Then the process and its memory are gone.

**Things it can do in the call** (beyond the PRD, only with Aman's yes): post the notes link in the chat; take a chat line like "task: Rohit sends the price list by Friday" as an action item. Reacting to spoken words needs live transcription, which this Mac can't carry.

**Not recorded:** video and screens. That would bring the gigabytes back, and recordings are never kept.

## Memory

| | Vexa | Ours, goal | Known? |
|---|---|---|---|
| Between calls | about 2 GB | 0 | by design |
| One call | 1.5 to 2 GB | under 500 MB; the call is stopped from growing past 800 MB | **to be measured** |
| 10 calls | 17 to 22 GB | about 5 GB | follows from it |
| 100 calls | 150 to 200 GB | about 50 GB | follows from it |

The page of Meet itself is most of it, and we can't make that smaller. "100 times lighter" is not possible with a browser in the call: that would be 15 to 20 MB. Between calls and for Zoom it is.

## Steps

| | What | Done when |
|---|---|---|
| 0 | **Trial:** the small browser in Docker joins one "ZZ" Meet call of ours, signed in with its own account, records it | The recording has all voices, names are right, memory and processor use are measured over a whole call. **Google refuses it, or it needs more than 800 MB: stop and decide again** |
| 1 | **Meet notetaker:** joining, waiting room, recording, names, watching, leaving, clear reasons when it fails | Tests against a stand-in Meet page; three real calls right, one with a guest from outside, one with 5 or more people |
| 2 | **Side by side:** one switch in PBS picks ours or Vexa | A week of real calls without a lost one |
| 3 | **Zoom** through RTMS, if used | A real Zoom call of ours |
| 4 | **Teams** with the same browser | Three real Teams calls |
| 5 | **Vexa goes:** its containers, images, folder, settings and the code that starts it | Nothing in PBS mentions it |

## What can go wrong

- **Google turns away automated browsers, signed in or not.** The biggest risk, and why the trial comes first. We would not disguise the bot. Left then: a Chrome extension of our own (one click per call, a colleague has to be in it, only calls opened in Chrome), Google's own recording for calls we host, and "Add call audio".
- **Meet changes its page.** Attendee changed its Meet code on nine days between 11 November and 17 December 2026. Ours will need repairs too, by us. Against it: names of buttons in one file, two ways for each important step, a daily test call, and "Add call audio" for the day it breaks.
- **Google closes the bot's account.** Use it for nothing else.
- **Zoom calls hosted by others** need the host's approval; how well that works is known only from [forum posts](https://devforum.zoom.us/t/error-2308-when-starting-rtms-via-rest-api-as-a-participant-in-an-external-meeting/144673). RTMS costs Zoom credits; no official price found.

## Licences

Our own code throughout. Vexa is Apache-2.0: parts could be used with its notice. Attendee is under the [Elastic License 2.0](https://github.com/attendee-labs/attendee/blob/main/LICENSE), which forbids offering it as a service: read it for ideas, take no code.

## What Aman has to do

1. One real meeting with several people, then two more, one of them hosted by somebody else.
2. Later: a Google account for the notetaker, before clients use it.
3. Say when Vexa may go (`/Users/aman/vexa`, its images and its code in PBS).
