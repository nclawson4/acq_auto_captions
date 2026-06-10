import { createClient } from '@deepgram/sdk';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface WordToken {
  word: string;
  punctuated: string;
  start: number;
  end: number;
  confidence: number;
  speaker: number;
  speakerConfidence: number;  // 0-1: how confident Deepgram is in the diarization label for this word
}

export interface TranscriptResult {
  words: WordToken[];
  durationSec: number;
  rawTranscript: string;
  speakers: number[];
  costMinutes: number;
}

export async function transcribe(audioPath: string): Promise<TranscriptResult> {
  const cacheDir = path.join(process.env.CACHE_DIR ?? '.cache', 'deepgram');
  await mkdir(cacheDir, { recursive: true });

  const audio = await readFile(audioPath);
  const hash = createHash('sha256').update(audio).digest('hex');
  const cachePath = path.join(cacheDir, `${hash}.json`);

  if (existsSync(cachePath)) {
    return JSON.parse(await readFile(cachePath, 'utf-8')) as TranscriptResult;
  }

  const dg = createClient(process.env.DEEPGRAM_API_KEY!);
  const { result, error } = await dg.listen.prerecorded.transcribeFile(audio, {
    model: 'nova-3',
    diarize: true,
    punctuate: true,
    smart_format: true,
    utterances: true,
    language: 'en',
  });
  if (error) throw error;
  if (!result) throw new Error('Deepgram returned no result');

  const channel = result.results.channels[0];
  const alt = channel.alternatives[0];
  const dgWords = alt.words ?? [];
  const words: WordToken[] = dgWords.map((w) => ({
    word: w.word,
    punctuated: w.punctuated_word ?? w.word,
    start: w.start,
    end: w.end,
    confidence: w.confidence ?? 1,
    speaker: (w as { speaker?: number }).speaker ?? 0,
    speakerConfidence: (w as { speaker_confidence?: number }).speaker_confidence ?? 1,
  }));
  const speakers = Array.from(new Set(words.map((w) => w.speaker))).sort();

  const out: TranscriptResult = {
    words,
    durationSec: result.metadata.duration,
    rawTranscript: alt.transcript,
    speakers,
    costMinutes: result.metadata.duration / 60,
  };

  await writeFile(cachePath, JSON.stringify(out, null, 2));
  return out;
}
