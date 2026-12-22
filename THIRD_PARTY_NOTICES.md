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
