import { NextResponse, type NextRequest } from 'next/server';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { jobDir, readStatus } from '@/lib/jobs/store';
import { jobFiles } from '@/lib/workflow/pipeline';
import { readEdits } from '@/lib/edits';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const dir = jobDir(id);
  if (!existsSync(dir)) return NextResponse.json({ error: 'not-found' }, { status: 404 });

  const status = await readStatus(id);
  const filename = status?.filename ?? 'input.mp4';
  const files = jobFiles(dir, filename);

  const transcriptRaw = existsSync(files.transcript) ? await readFile(files.transcript, 'utf-8') : null;
  const speakersRaw = existsSync(files.speakerAssignments) ? await readFile(files.speakerAssignments, 'utf-8') : null;
  const segmentsRaw = existsSync(files.segments) ? await readFile(files.segments, 'utf-8') : null;
  const numbersRaw = existsSync(files.numberRewrites) ? await readFile(files.numberRewrites, 'utf-8') : null;
  const emphasisRaw = existsSync(files.emphasis) ? await readFile(files.emphasis, 'utf-8') : null;
  const edits = await readEdits(files.edits);

  const transcript = transcriptRaw ? JSON.parse(transcriptRaw) : null;
  const speakers = speakersRaw ? JSON.parse(speakersRaw) : null;
  const segments = segmentsRaw ? JSON.parse(segmentsRaw) : null;
  const numberRewrites = numbersRaw ? JSON.parse(numbersRaw) : null;
  const emphasis = emphasisRaw ? (JSON.parse(emphasisRaw) as { indices?: number[] }).indices ?? [] : [];

  return NextResponse.json({
    id,
    status: status?.status ?? 'processing',
    phase: status?.phase ?? null,
    phaseStartedAt: status?.phaseStartedAt ?? null,
    startedAt: status?.startedAt ?? null,
    durationSec: status?.durationSec ?? null,
    filename,
    error: status?.error,
    transcript,
    speakers,
    numberRewrites,
    emphasis,
    edits,
    segments,
    hasOutput: existsSync(files.output),
    now: Date.now(),
  });
}
