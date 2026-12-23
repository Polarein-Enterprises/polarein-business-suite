# Third-party notices

## Notype

The transcription clean-up of PBS Meetings uses methods from Notype (github.com/nishant-Tiwari24/notype): the filter for
phrases a speech model invents in silence, the contract and the guards of the text clean-up pass, and the cool-down of a
rate-limited provider. The code was rewritten for PBS (`server/stt/filter.ts`, `server/stt/groq.ts`,
`src/lib/meetings/cleanup.ts`, `src/server/meetings/cleanup.ts`).

```
MIT License

Copyright (c) 2026 Nishant Tiwari
Copyright (c) 2026 Zach Latta

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## SCOWL word lists

`src/lib/meetings/english-words.txt` is the lowercase words (size 60 and below) of SCOWL, http://wordlist.aspell.net/,
taken from the `wordlist-english` package (MIT).

```
Copyright 2000-2016 by Kevin Atkinson

Permission to use, copy, modify, distribute and sell these word lists, the associated scripts, the output created from
the scripts, and its documentation for any purpose is hereby granted without fee, provided that the above copyright
notice appears in all copies and that both that copyright notice and this permission notice appear in supporting
documentation. Kevin Atkinson makes no representations about the suitability of this array for any purpose. It is
provided "as is" without express or implied warranty.
```

## Whisper-Hindi2Hinglish-Apex (speech model, downloaded at install)

By Oriserve, https://huggingface.co/Oriserve/Whisper-Hindi2Hinglish-Apex, revision f3214eed20b4e4d4144e739982d911f87b9cb223.
Licence: Apache License 2.0 (as stated on its model card), based on openai/whisper-large-v3-turbo (MIT). PBS does not ship
the weights: the install step downloads them and converts them to CTranslate2 (float16) on the customer's server, which
is the only change made to them. The model card says its training data mixes open and proprietary sources.

## Libraries under other licences than MIT, Apache, BSD or ISC

| What | Licence | Where it is used |
|---|---|---|
| @blocknote/core, react, mantine, code-block, server-util | MPL-2.0 | The page editor. Used unchanged; source: https://github.com/TypeCellOS/BlockNote |
| libheif-js (through heic-convert) | LGPL-3.0 | Turning HEIC photos into JPEG (WebAssembly). Source: https://github.com/catdad-experiments/libheif-js |
| libvips (through sharp, installed with Next.js) | LGPL-3.0-or-later | Next.js image handling. Source: https://github.com/libvips/libvips |
| jszip (through exceljs) | MIT or GPL-3.0, used under MIT | Excel import and export |
| caniuse-lite (through Next.js) | CC-BY-4.0 | Browser support data used while building. https://caniuse.com |
| sentry command line (through @sentry/nextjs) | FSL-1.1-Apache-2.0 | Build step only |
| lightningcss (through Tailwind) | MPL-2.0 | Build step only |

## Programs and libraries in the server images

| What | Licence | Where it is used |
|---|---|---|
| FFmpeg (Debian package) | GPL build | Audio conversion, run as a separate program |
| FFmpeg libraries bundled in PyAV, with libx264 and libx265 | LGPL-3.0; libx264 and libx265 are GPL-2.0-or-later | Reading audio in the speech engine |
| PostgreSQL | PostgreSQL Licence | The database, its own container |
| Caddy | Apache-2.0 | HTTPS in the dedicated install |

## Speech models (downloaded at install, not in this repository)

| Model | Licence |
|---|---|
| Whisper large-v3-turbo (OpenAI), converted | MIT |
| Silero voice activity detection | MIT |
| pyannote segmentation 3.0 (sherpa-onnx export) | MIT |
| 3D-Speaker ERes2Net speaker embeddings (sherpa-onnx export) | Apache-2.0, as the 3D-Speaker project states |
| WeSpeaker ResNet34-LM speaker embeddings, trained on VoxCeleb2 by the WeSpeaker authors (sherpa-onnx export) | CC BY 4.0 (the weights; credit: the WeSpeaker project and VoxCeleb by Nagrani, Chung, Xie and Zisserman). Model: <https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM>, licence note: <https://github.com/wenet-e2e/wespeaker/blob/master/docs/pretrained.md>. Training data: <https://mm.kaist.ac.kr/datasets/voxceleb/> ("for research purposes" under CC BY 4.0; video copyright stays with its owners). Code: Apache-2.0 |

## Fonts

| Fonts | Licence | Where |
|---|---|---|
| Switzer, Satoshi, General Sans, Clash Display, Cabinet Grotesk (Indian Type Foundry) | ITF Free Font License, `src/app/fonts/*/FFL.txt`. Files must not be passed on: the repository stays private | Font choices |
| Inter, DM Sans, Fraunces, Geist, IBM Plex Mono, JetBrains Mono, Lora, Manrope, Newsreader, Plus Jakarta Sans, Source Serif 4 | SIL Open Font License 1.1 | Font choices, fetched by the build |

Service logos and their licences: `docs/BRAND-ASSETS.md`.

