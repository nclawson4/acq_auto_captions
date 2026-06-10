import path from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

export const JOBS_DIR = path.join(process.cwd(), '.data', 'jobs');

export type JobPhase =
  | 'queued'
  | 'extract-audio'
  | 'transcribe'
  | 'speaker-match'
  | 'currency-pass'
  | 'emphasis-pass'
  | 'split-segments'
  | 'render-ass'
  | 'burn'
  | 'done';

// Coarse per-phase weights (relative — total normalized client-side). Tuned so the bar moves
// continuously through the pipeline for a typical 1-2 minute clip.
export const PHASE_WEIGHTS: Record<JobPhase, number> = {
  'queued': 1,
  'extract-audio': 5,
  'transcribe': 20,
  'speaker-match': 15,
  'currency-pass': 1,
  'emphasis-pass': 10,
  'split-segments': 1,
  'render-ass': 1,
  'burn': 25,
  'done': 0,
};

export const PHASE_LABELS: Record<JobPhase, string> = {
  'queued': 'Queued',
  'extract-audio': 'Extracting audio',
  'transcribe': 'Transcribing + diarizing (Deepgram)',
  'speaker-match': 'Identifying main speaker',
  'currency-pass': 'Formatting numbers',
  'emphasis-pass': 'Picking emphasis words',
  'split-segments': 'Splitting captions',
  'render-ass': 'Building subtitles',
  'burn': 'Burning subtitles into video',
  'done': 'Done',
};

export interface JobSummary {
  id: string;
  status: 'processing' | 'ready' | 'error';
  phase?: JobPhase;
  hasOutput: boolean;
  segments?: number;
  costUsd?: number;
  filename?: string;
  durationSec?: number;
  updatedAt?: number;
  error?: string;
  startedAt?: number;
}

export async function ensureJobsDir(): Promise<void> {
  if (!existsSync(JOBS_DIR)) await mkdir(JOBS_DIR, { recursive: true });
}

export function jobDir(id: string): string {
  return path.join(JOBS_DIR, id);
}

export function newJobId(): string {
  return randomBytes(4).toString('hex') + Date.now().toString(36).slice(-4);
}

export interface StatusFile {
  status: JobSummary['status'];
  phase?: JobPhase;
  filename?: string;
  durationSec?: number;     // input video duration (known after probe)
  startedAt?: number;       // ms epoch of pipeline start
  phaseStartedAt?: number;  // ms epoch when current phase started
  error?: string;
}

export async function writeStatus(id: string, patch: Partial<StatusFile>): Promise<void> {
  await mkdir(jobDir(id), { recursive: true });
  const existing = (await readStatus(id)) ?? ({ status: 'processing' } as StatusFile);
  const merged: StatusFile = { ...existing, ...patch };
  await writeFile(path.join(jobDir(id), 'status.json'), JSON.stringify(merged, null, 2));
}

export async function readStatus(id: string): Promise<StatusFile | null> {
  const p = path.join(jobDir(id), 'status.json');
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(await readFile(p, 'utf-8')) as StatusFile;
  } catch {
    return null;
  }
}

export async function setPhase(id: string, phase: JobPhase): Promise<void> {
  await writeStatus(id, { phase, phaseStartedAt: Date.now() });
}

export async function listJobs(): Promise<JobSummary[]> {
  if (!existsSync(JOBS_DIR)) return [];
  const entries = await readdir(JOBS_DIR, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const out: JobSummary[] = [];
  for (const id of dirs) out.push(await summarize(id));
  return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function summarize(id: string): Promise<JobSummary> {
  const dir = jobDir(id);
  const status = await readStatus(id);
  const out = path.join(dir, 'output.mp4');
  const costPath = path.join(dir, 'cost.json');
  const segPath = path.join(dir, 'segments.json');
  const hasOutput = existsSync(out);
  let costUsd: number | undefined;
  let segments: number | undefined;
  if (existsSync(costPath)) {
    try {
      const c = JSON.parse(await readFile(costPath, 'utf-8')) as { totalUsd?: number };
      costUsd = c.totalUsd;
    } catch {}
  }
  if (existsSync(segPath)) {
    try {
      const s = JSON.parse(await readFile(segPath, 'utf-8')) as unknown[];
      segments = Array.isArray(s) ? s.length : undefined;
    } catch {}
  }
  const updatedAt = hasOutput ? statSync(out).mtimeMs : existsSync(dir) ? statSync(dir).mtimeMs : undefined;
  return {
    id,
    status: status?.status ?? (hasOutput ? 'ready' : 'processing'),
    phase: status?.phase,
    hasOutput,
    segments,
    costUsd,
    filename: status?.filename,
    durationSec: status?.durationSec,
    startedAt: status?.startedAt,
    updatedAt,
    error: status?.error,
  };
}
