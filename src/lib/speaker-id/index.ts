import { spawn } from 'node:child_process';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { WordToken } from '../deepgram/transcribe';

const SCRIPT = path.resolve('python/speaker_id/embed.py');

async function runPython(args: string[]): Promise<void> {
  const PY = process.env.PYTHON_BIN ?? 'python';
  return new Promise((resolve, reject) => {
    const proc = spawn(PY, [SCRIPT, ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`python exited ${code}`))));
  });
}

export async function buildReferenceEmbedding(refAudio: string): Promise<string> {
  const cacheDir = path.join(process.env.CACHE_DIR ?? '.cache', 'speaker-ref');
  await mkdir(cacheDir, { recursive: true });
  const buf = await readFile(refAudio);
  const hash = createHash('sha256').update(buf).digest('hex');
  const out = path.join(cacheDir, `${hash}.npy`);
  if (!existsSync(out)) await runPython(['reference', refAudio, out]);
  return out;
}

export interface SpeakerMatchResult {
  mainSpeakerId: number;
  score: number;
  perSpeaker: Record<string, { cosine: number; n_clips: number }>;
}

export async function matchMainSpeaker(opts: {
  videoAudio: string;
  refEmbedding: string;
  words: WordToken[];
}): Promise<SpeakerMatchResult> {
  // Build per-speaker segments from word tokens by merging adjacent same-speaker windows.
  const segments: { speaker: number; start: number; end: number }[] = [];
  for (const w of opts.words) {
    const last = segments[segments.length - 1];
    if (last && last.speaker === w.speaker && w.start - last.end < 0.5) {
      last.end = w.end;
    } else {
      segments.push({ speaker: w.speaker, start: w.start, end: w.end });
    }
  }
  const tmpSeg = path.join(process.env.CACHE_DIR ?? '.cache', 'speaker-seg-' + Date.now() + '.json');
  await mkdir(path.dirname(tmpSeg), { recursive: true });
  await writeFile(tmpSeg, JSON.stringify(segments));
  const outJson = tmpSeg.replace('.json', '.out.json');
  await runPython(['match', opts.videoAudio, opts.refEmbedding, tmpSeg, outJson]);
  return JSON.parse(await readFile(outJson, 'utf-8')) as SpeakerMatchResult;
}
