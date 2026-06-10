# AI Captions

Caption short-form video for under a dollar instead of seven. One Deepgram call, one Claude call, and an interactive editor for everything the model misses.

## Cost story

| | Per finished short |
|---|---|
| Freelance / agency editor | $5 to $10 |
| Off-the-shelf captioning SaaS | $1 to $3 |
| **This pipeline** | **$0.02 to $0.08** |

10x cheaper than a SaaS, 250x cheaper than human labor, at the same finished quality. Proof is below.

## Side by side

Left half of each clip is a human-edited reference. Right half is this pipeline, fully automatic from upload to burned mp4. The two halves share a source video so they stay in sync.

![gold 1](docs/demo/gold-1.webp)
![gold 2](docs/demo/gold-2.webp)
![gold 3](docs/demo/gold-3.webp)

## What it does

Upload an mp4. The pipeline:

1. Extracts mono 16kHz audio with ffmpeg.
2. Sends it to Deepgram Nova-3 for word-level timestamps, confidence, and speaker diarization.
3. Runs Resemblyzer against a reference voice sample to label the main speaker (rendered white). Everyone else is yellow.
4. Regex-formats numeric runs (`one point five million dollars` becomes `$1.5M`, `thirty percent` becomes `30%`).
5. Asks Claude Sonnet 4.6 which words deserve visual emphasis. One call, cached.
6. Splits the words into center-aligned single-line caption segments that fit the video's padded width.
7. Burns the libass subtitle file into the mp4 with ffmpeg.

Total wall-clock for a 90-second clip is around 45 seconds on a laptop.

## Editor

Four modes in the header, one click to switch between them.

| Mode | Click a word |
|---|---|
| **Color** | flips speaker color. Shift-click for range. |
| **Edit text** | inline rename. Enter commits, Esc cancels. |
| **Add words** | a `+` appears between every word; click to insert. |
| **Remove** | strikes the word out. Click again to restore. |

Hit **Re-burn**. The mp4 regenerates with the edits in 20 to 30 seconds. Deepgram and Claude do not run again (results are cached on disk).

## How edits flow into the burn

Edits live in a single per-job `edits.json`:

```ts
{
  speakerOverrides: { [wordIndex]: 'speaker' | 'other' },
  textOverrides:    { [wordIndex]: string },
  insertions:       { [afterWordIndex]: { text, role }[] },
  removals:         number[]
}
```

The splitter applies these on top of the immutable Deepgram transcript before the segment pass. No state mutation. Every change is reproducible and undoable by editing the JSON.

## Caption invariants

- Captions never exceed `videoWidth * (1 - 2 * sidePadding)`. Anything that would overflow gets split on whitespace. A final assertion throws if any segment is still wider than the safe area, so a bad render never ships.
- Captions never wrap onto a second line (`WrapStyle: 2` in libass).
- Sentence-ending punctuation always flushes the segment so the next sentence starts on a new frame.
- Consecutive captions cannot overlap in time (clamped at render).

## Stack

- Next.js 16 (App Router), Tailwind, React Server Components.
- Anthropic SDK (Sonnet 4.6), Deepgram SDK, libass + ffmpeg.
- Python venv with Resemblyzer for the voice-match step.

## Run it locally

```bash
git clone https://github.com/nclawson4/acq_auto_captions
cd acq_auto_captions
cp .env.example .env.local        # fill in ANTHROPIC_API_KEY, DEEPGRAM_API_KEY, APP_PASSWORD

npm install
python -m venv .venv
.venv/Scripts/pip install -r python/speaker_id/requirements.txt
npm run dev
```

Open http://localhost:3000, sign in, upload a short clip.

ffmpeg must be on `PATH`. The default caption font is Century Gothic; drop a copy of the `.ttf` file in `assets/fonts/` or change `FONT_NAME` in `src/app/api/upload/route.ts` to a font you have installed. `Inter-BlackItalic.ttf` ships with the repo as a fallback.

## Cost reference

Measured at Sonnet 4.6 input / output rates ($3 / $15 per million tokens) plus Deepgram Nova-3 at $0.0043 per minute.

| Length | Words | Claude tokens (in / out) | Per video |
|---|---|---|---|
| 60s | 280 | 2.7k / 0.6k | $0.018 |
| 90s | 410 | 4.0k / 0.9k | $0.027 |
| 2 min | 540 | 5.2k / 1.2k | $0.034 |

Re-edits and re-burns cost zero. The cache key is the transcript content plus the prompt version, so iterating on captions for the same video is free after the first pass.
