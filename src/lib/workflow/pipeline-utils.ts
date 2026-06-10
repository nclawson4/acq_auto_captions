import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { jobFiles } from './pipeline';
import { buildAss } from '../ass/builder';
import { buildRenderWords, splitIntoSegments, DEFAULT_CONFIG, type CaptionSegment } from '../caption-splitter';
import { probeVideo } from '../ffmpeg/burn';
import { readEdits } from '../edits';
import type { NumberRewrite } from '../currency';
import type { TranscriptResult } from '../deepgram/transcribe';

const FONT_PX = 82;

interface SpeakerMatch {
  mainSpeakerId: number;
  score: number;
  perSpeaker: Record<string, { cosine: number; n_clips: number }>;
}

/**
 * Regenerate segments.json + captions.ass from the current transcript + edits, WITHOUT burning
 * the mp4. Used for the editor's save-and-preview path — browser overlays captions on the
 * existing burned output until the user explicitly re-exports.
 */
export async function renderSegmentsOnly(jobDir: string, filename: string): Promise<number> {
  const files = jobFiles(jobDir, filename);
  if (!existsSync(files.transcript)) throw new Error('transcript missing');
  if (!existsSync(files.speakerAssignments)) throw new Error('speakers missing');

  const transcript = JSON.parse(await readFile(files.transcript, 'utf-8')) as TranscriptResult;
  const speakers = JSON.parse(await readFile(files.speakerAssignments, 'utf-8')) as SpeakerMatch;
  const numberRewrites: NumberRewrite[] = existsSync(files.numberRewrites)
    ? (JSON.parse(await readFile(files.numberRewrites, 'utf-8')) as NumberRewrite[])
    : [];
  const emphasis: number[] = existsSync(files.emphasis)
    ? ((JSON.parse(await readFile(files.emphasis, 'utf-8')) as { indices?: number[] }).indices ?? [])
    : [];
  const edits = await readEdits(files.edits);

  const probe = await probeVideo(files.inputVideo);
  const renderWords = buildRenderWords({
    words: transcript.words,
    mainSpeakerId: speakers.mainSpeakerId,
    edits,
    numberRewrites,
    emphasis,
  });
  const cfg = { ...DEFAULT_CONFIG, videoWidthPx: probe.width, baseFontPx: FONT_PX };
  const segments: CaptionSegment[] = splitIntoSegments(renderWords, cfg);
  await writeFile(files.segments, JSON.stringify(segments, null, 2));

  const ass = buildAss(segments, {
    videoWidth: probe.width,
    videoHeight: probe.height,
    fontName: 'Century Gothic',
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

  return segments.length;
}
