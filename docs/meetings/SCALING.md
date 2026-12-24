# Many meetings at once (24 Dec 2026)

What one meeting costs, what a server can carry, and what to add for 100 or 1,000 at once. Measured figures say so; the rest is worked out from them and has not been tried.

## How the work is spread

- **During the meeting:** every two minutes of new sound are transcribed in the background and their voices separated (`server/stt/ahead.ts`, job `transcribe_ahead`). Nothing is shown. This is not the live transcript, which stays off.
- **After Stop:** only the end is left (two minutes or so at most), then the clean-up (up to 6 requests to Claude at once) and the notes.
- **Too much at once:** finished meetings always go first. A running one then gets fewer pieces done during the call and more after Stop, up to all of it, as before. Nothing is lost, it takes longer.
- `PBS_AHEAD=0` switches the work during the call off.

## What one running meeting needs

| Part | Needs | From |
|---|---|---|
| Speech to text (Apex, processors only) | about 2 processor cores | measured on the Mac (M2): 0.48 of the sound's length on 4 cores |
| Voices | about 0.7 core | measured on the Mac: 0.19 of the length on 4 threads |
| Notetaker bot | about 0.1 core, 350 to 560 MB | Measured 24 Dec with our own bot, two people in the call. Larger calls: not measured |
| PBS itself, database | little | |

So a server with 4 cores and 8 GB carries **one or two meetings at once** at full speed. More than that are finished one after the other.

## 100 and 1,000 at once

No single server does this. Three things grow, each on its own:

| | 100 meetings | 1,000 meetings |
|---|---|---|
| Speech engine on graphics cards (RTX 3070 Ti class) | 4 to 9 cards | 35 to 85 cards |
| or on processors only | about 200 cores | about 2,000 cores |
| Voices (`worker` processes) | about 70 cores | about 700 cores |
| Notetaker bots (worked out from calls of two people) | 10 to 30 cores, about 50 GB | 100 to 300 cores, about 500 GB |
| Claude (20-minute meetings that all end together) | about 3 million output tokens | about 30 million |

- The cards are an estimate: the engine's makers measured 1 min 3 s for 13 minutes of sound with a larger model on that card ([faster-whisper](https://github.com/SYSTRAN/faster-whisper)); smaller models like ours are said to be up to 2.7 times quicker ([issue 1030](https://github.com/SYSTRAN/faster-whisper/issues/1030)). Measure on the real card before buying.
- PBS sends all bots to one notetaker service (`NOTETAKER_URL`), and that one takes `NOTETAKER_CALLS` at once. Spreading bots over several servers is not built. How many calls Google lets one account join at once is not known either.
- Claude's limit per minute belongs to each organisation's own key. Above it requests are tried again later, so the notes come later.

## How to grow

1. **A second worker on the same server** (more cores): `MEETINGS_MANY_WORKERS=1` in `.env`, then in `deploy/`: `docker compose -f compose.dedicated.yaml --profile workers up -d --scale worker=2`. Each worker has its own engine and needs about 3.5 GB.
2. **Workers on other servers:** the same, with the same `.env`, the same database and the data folder shared between them (`/app/data`, for example over NFS). All of them need `MEETINGS_MANY_WORKERS=1`, the collab server too. `MEETINGS_TRANSCRIBE_AT_ONCE=0` on the collab server leaves the transcribing to the workers.
3. **The engine on graphics cards:** run `docker/stt-faster-whisper/server.py` there with `FW_DEVICE=cuda FW_COMPUTE=int8_float16 --workers 4`, and in PBS `WHISPER_SERVER_URL=<its address, or that of a load balancer before several>`, `WHISPER_PARALLEL` and `MEETINGS_TRANSCRIBE_AT_ONCE` set to what they take together. The engine has no password: keep it on a private network. The image has no NVIDIA libraries yet.

| Variable | What |
|---|---|
| `PBS_AHEAD` | `0`: transcribe only after Stop |
| `PBS_AHEAD_MS` | Length of one piece, 120000 by default. Shorter leaves less after Stop and costs more work |
| `MEETINGS_TRANSCRIBE_AT_ONCE` | Recordings one process transcribes at once, 1 by default |
| `MEETINGS_JOBS_AT_ONCE` | Other meeting jobs (joining sound, notes) at once in one process, 6 by default |
| `MEETINGS_MANY_WORKERS` | `1` as soon as more than one process takes meeting jobs. Without it a restart of one would take the others' jobs |

**Not tried:** more than one real meeting at once, workers on several servers, a graphics card, Kubernetes. Tried: the hand-over of a job when its worker goes silent (database test).
