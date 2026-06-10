import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { transcribe, type TranscriptResult } from '../deepgram/transcribe';
import {
  buildRenderWords,
  splitIntoSegments,
  DEFAULT_CONFIG,
  type CaptionSegment,
} from '../caption-splitter';
import { buildAss } from '../ass/builder';
import { extractAudio, burnSubtitles, probeVideo } from '../ffmpeg/burn';
import { buildReferenceEmbedding, matchMainSpeaker } from '../speaker-id';
import { detectNumberRewrites, type NumberRewrite } from '../currency';
import { readEdits, writeEdits, emptyEdits, type JobEdits } from '../edits';
import { callClaude, extractJSON, getModel } from '../claude/client';
import { EMPHASIS_SYSTEM, emphasisUser, type EmphasisOutput } from '../../prompts/emphasis';

import { setPhase, writeStatus } from '../jobs/store';

export interface ProcessJobOpts {
  inputVideo: string;
  referenceAudio: string;
  jobDir: string;
  jobId: string;
  fontsDir: string;
  fontName: string;
}

export interface ProcessResult {
  outputVideo: string;
  segments: CaptionSegment[];
  costUsd: number;
}

async function readJson<T>(p: string): Promise<T | null> {
  if (!existsSync(p)) return null;
  return JSON.parse(await readFile(p, 'utf-8')) as T;
}
async function writeJson(p: string, v: unknown): Promise<void> {
  await writeFile(p, JSON.stringify(v, null, 2));
}

const FONT_PX = 82;

interface SpeakerMatch {
  mainSpeakerId: number;
  score: number;
  perSpeaker: Record<string, { cosine: number; n_clips: number }>;
}

export interface JobFiles {
  inputVideo: string;
  audio: string;
  transcript: string;
  speakerAssignments: string;
  numberRewrites: string;
  emphasis: string;
  edits: string;
  segments: string;
  ass: string;
  output: string;
  cost: string;
}

export function jobFiles(jobDir: string, inputVideoName = 'input.mp4'): JobFiles {
  const A = (n: string) => path.join(jobDir, n);
  return {
    inputVideo: A(inputVideoName),
    audio: A('audio.wav'),
    transcript: A('transcript.json'),
    speakerAssignments: A('speakers.json'),
    numberRewrites: A('number-rewrites.json'),
    emphasis: A('emphasis.json'),
    edits: A('edits.json'),
    segments: A('segments.json'),
    ass: A('captions.ass'),
    output: A('output.mp4'),
    cost: A('cost.json'),
  };
}

/**
 * Full pipeline run on first upload: transcribe, identify speakers, detect number rewrites,
 * then build caption segments + ASS + burn the output mp4.
 */
export async function processJob(opts: ProcessJobOpts): Promise<ProcessResult> {
  await mkdir(opts.jobDir, { recursive: true });
  const files = jobFiles(opts.jobDir, path.basename(opts.inputVideo));

  await writeStatus(opts.jobId, { startedAt: Date.now() });
  await setPhase(opts.jobId, 'extract-audio');
  const probe = await probeVideo(opts.inputVideo);
  await writeStatus(opts.jobId, { durationSec: probe.durationSec });
  if (!existsSync(files.audio)) await extractAudio(opts.inputVideo, files.audio);

  await setPhase(opts.jobId, 'transcribe');
  let transcript = await readJson<TranscriptResult>(files.transcript);
  if (!transcript) {
    transcript = await transcribe(files.audio);
    await writeJson(files.transcript, transcript);
  }

  await setPhase(opts.jobId, 'speaker-match');
  let speakerMatch = await readJson<SpeakerMatch>(files.speakerAssignments);
  if (!speakerMatch) {
    const refEmb = await buildReferenceEmbedding(opts.referenceAudio);
    speakerMatch = await matchMainSpeaker({
      videoAudio: files.audio,
      refEmbedding: refEmb,
      words: transcript.words,
    });
    await writeJson(files.speakerAssignments, speakerMatch);
  }

  await setPhase(opts.jobId, 'currency-pass');
  let numberRewrites = await readJson<NumberRewrite[]>(files.numberRewrites);
  if (!numberRewrites) {
    numberRewrites = detectNumberRewrites(transcript.words);
    await writeJson(files.numberRewrites, numberRewrites);
  }

  await setPhase(opts.jobId, 'emphasis-pass');
  let emphasis = await readJson<EmphasisRecord>(files.emphasis);
  let emphasisTokens = { in: 0, out: 0 };
  if (!emphasis) {
    const r = await callClaude({
      system: EMPHASIS_SYSTEM,
      user: emphasisUser(transcript.words),
      cacheKey: `emphasis-v1:${transcript.rawTranscript.slice(0, 200)}:${transcript.words.length}`,
      maxTokens: 4096,
    });
    const parsed = extractJSON<EmphasisOutput>(r.text);
    const indices = sanitizeEmphasisIndices(parsed.emphasis ?? [], transcript.words.length);
    emphasis = { model: getModel(), indices };
    emphasisTokens = { in: r.inputTokens, out: r.outputTokens };
    await writeJson(files.emphasis, emphasis);
  }

  if (!existsSync(files.edits)) await writeEdits(files.edits, emptyEdits());

  // Build + burn initial output (phases written inside renderInternal).
  await renderInternal({
    jobDir: opts.jobDir,
    inputVideoBasename: path.basename(opts.inputVideo),
    fontsDir: opts.fontsDir,
    fontName: opts.fontName,
    probe,
    jobId: opts.jobId,
  });

  // Cost: Deepgram + the single Claude emphasis call (Sonnet 4.6 pricing).
  const PRICING: Record<string, { in: number; out: number }> = {
    'claude-opus-4-7': { in: 15, out: 75 },
    'claude-sonnet-4-6': { in: 3, out: 15 },
    'claude-haiku-4-5': { in: 0.8, out: 4 },
  };
  const model = getModel();
  const price = PRICING[model] ?? PRICING['claude-sonnet-4-6'];
  const deepgramCost = transcript.costMinutes * 0.0043;
  const claudeCost = (emphasisTokens.in / 1_000_000) * price.in + (emphasisTokens.out / 1_000_000) * price.out;
  const totalUsd = deepgramCost + claudeCost;
  await writeJson(files.cost, {
    model,
    deepgramMinutes: transcript.costMinutes,
    deepgramUsd: deepgramCost,
    claudeTokens: { emphasisIn: emphasisTokens.in, emphasisOut: emphasisTokens.out },
    claudeUsd: claudeCost,
    totalUsd,
  });

  const segments = (await readJson<CaptionSegment[]>(files.segments)) ?? [];
  return { outputVideo: files.output, segments, costUsd: totalUsd };
}

interface EmphasisRecord {
  model: string;
  indices: number[];
}

function sanitizeEmphasisIndices(indices: number[], wordCount: number): number[] {
  const seen = new Set<number>();
  for (const n of indices) {
    if (Number.isInteger(n) && n >= 0 && n < wordCount) seen.add(n);
  }
  const sorted = Array.from(seen).sort((a, b) => a - b);
  // Hard cap: never allow 3+ consecutive emphasis marks. If found, drop the middle.
  const out: number[] = [];
  for (const i of sorted) {
    const n1 = out.length >= 1 ? out[out.length - 1] : null;
    const n2 = out.length >= 2 ? out[out.length - 2] : null;
    if (n1 != null && n2 != null && n1 === i - 1 && n2 === i - 2) {
      // i-2, i-1, i would form a run of three. Drop i (keep the first two).
      continue;
    }
    out.push(i);
  }
  return out;
}

/**
 * Re-render captions after the user edits. Skips Deepgram + speaker-id + numbers (all cached).
 * Reads edits.json, rebuilds segments + ASS, re-burns the mp4.
 */
export interface RenderJobOpts {
  jobDir: string;
  inputVideoBasename?: string;
  fontsDir: string;
  fontName: string;
}

export async function renderJob(opts: RenderJobOpts): Promise<{ outputVideo: string; segments: CaptionSegment[] }> {
  const files = jobFiles(opts.jobDir, opts.inputVideoBasename ?? 'input.mp4');
  if (!existsSync(files.transcript)) throw new Error('transcript missing — run processJob first');
  if (!existsSync(files.speakerAssignments)) throw new Error('speakers missing — run processJob first');
  const probe = await probeVideo(files.inputVideo);
  return renderInternal({
    jobDir: opts.jobDir,
    inputVideoBasename: opts.inputVideoBasename ?? path.basename(files.inputVideo),
    fontsDir: opts.fontsDir,
    fontName: opts.fontName,
    probe,
    forceReburn: true,
  });
}

interface RenderInternalOpts {
  jobDir: string;
  inputVideoBasename: string;
  fontsDir: string;
  fontName: string;
  probe: { width: number; height: number; durationSec: number; fps: number };
  forceReburn?: boolean;
  jobId?: string;
}

async function renderInternal(opts: RenderInternalOpts): Promise<{ outputVideo: string; segments: CaptionSegment[] }> {
  const files = jobFiles(opts.jobDir, opts.inputVideoBasename);
  const transcript = (await readJson<TranscriptResult>(files.transcript))!;
  const speakers = (await readJson<SpeakerMatch>(files.speakerAssignments))!;
  const numberRewrites = (await readJson<NumberRewrite[]>(files.numberRewrites)) ?? [];
  const emphasis = (await readJson<EmphasisRecord>(files.emphasis))?.indices ?? [];
  const edits = await readEdits(files.edits);

  if (opts.jobId) await setPhase(opts.jobId, 'split-segments');
  const renderWords = buildRenderWords({
    words: transcript.words,
    mainSpeakerId: speakers.mainSpeakerId,
    edits,
    numberRewrites,
    emphasis,
  });
  const cfg = {
    ...DEFAULT_CONFIG,
    videoWidthPx: opts.probe.width,
    baseFontPx: FONT_PX,
  };
  const segments = splitIntoSegments(renderWords, cfg);
  await writeJson(files.segments, segments);

  if (opts.jobId) await setPhase(opts.jobId, 'render-ass');
  const ass = buildAss(segments, {
    videoWidth: opts.probe.width,
    videoHeight: opts.probe.height,
    fontName: opts.fontName,
    baseFontSize: FONT_PX,
    outlinePx: Math.max(1, Math.round(FONT_PX * 0.02)),
    shadowXPx: Math.round(FONT_PX * 0.06),
    shadowYPx: Math.round(FONT_PX * 0.07),
    shadowMode: edits.style.shadowStyle,
    blurPx: Math.max(6, Math.round(FONT_PX * 0.12)),
    dropAnimation: edits.style.dropAnimation,
    dropAnimationMs: 180,
    dropAnimationOffsetPx: Math.max(2, Math.round(FONT_PX * 0.035)),
  });
  await writeFile(files.ass, ass);

  if (opts.forceReburn || !existsSync(files.output)) {
    if (opts.jobId) await setPhase(opts.jobId, 'burn');
    await burnSubtitles({
      inputVideo: files.inputVideo,
      assPath: files.ass,
      outputPath: files.output,
      fontsDir: opts.fontsDir,
    });
  }
  if (opts.jobId) await setPhase(opts.jobId, 'done');
  return { outputVideo: files.output, segments };
}

export async function saveEdits(jobDir: string, edits: JobEdits): Promise<void> {
  const files = jobFiles(jobDir);
  await writeEdits(files.edits, edits);
}
