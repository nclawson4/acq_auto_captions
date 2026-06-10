import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';

export type SpeakerRole = 'speaker' | 'other';

export interface InsertedWord {
  text: string;
  role: SpeakerRole;
}

export interface JobEdits {
  speakerOverrides: Record<number, SpeakerRole>;
  textOverrides: Record<number, string>;
  // insertions[i] = words to inject AFTER source word index i.
  // Use -1 to inject at the very beginning of the transcript.
  insertions: Record<number, InsertedWord[]>;
  // Source word indices to omit from the burned captions. They stay visible in the editor
  // (struck-through) so the user can restore them — they just don't render to the video.
  removals: number[];
}

export function emptyEdits(): JobEdits {
  return { speakerOverrides: {}, textOverrides: {}, insertions: {}, removals: [] };
}

export async function readEdits(path: string): Promise<JobEdits> {
  if (!existsSync(path)) return emptyEdits();
  try {
    const data = JSON.parse(await readFile(path, 'utf-8')) as Partial<JobEdits>;
    return {
      speakerOverrides: data.speakerOverrides ?? {},
      textOverrides: data.textOverrides ?? {},
      insertions: data.insertions ?? {},
      removals: Array.isArray(data.removals) ? data.removals : [],
    };
  } catch {
    return emptyEdits();
  }
}

export async function writeEdits(path: string, edits: JobEdits): Promise<void> {
  await writeFile(path, JSON.stringify(edits, null, 2));
}
