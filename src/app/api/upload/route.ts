import { NextResponse, type NextRequest } from 'next/server';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureJobsDir, jobDir, newJobId, writeStatus } from '@/lib/jobs/store';
import { processJob } from '@/lib/workflow/pipeline';

export const maxDuration = 600;

const REF_PATH = path.join(process.cwd(), 'evals', 'golden', 'reference-alex.mp3');
const FONTS_DIR = path.join(process.cwd(), 'assets', 'fonts');
const FONT_NAME = 'Century Gothic';

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const file = form.get('video');
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: 'no-file' }, { status: 400 });
  }

  await ensureJobsDir();
  const id = newJobId();
  const dir = jobDir(id);
  await mkdir(dir, { recursive: true });

  const inputName = sanitizeFilename(file.name || 'input.mp4');
  const inputPath = path.join(dir, inputName);
  const buf = Buffer.from(await file.arrayBuffer());
  await writeFile(inputPath, buf);
  await writeStatus(id, { status: 'processing', phase: 'queued', filename: inputName, startedAt: Date.now() });

  // Run the pipeline in the background. The client polls /api/jobs/[id]/state to know when it's ready.
  void runPipelineInBackground(id, inputPath);

  return NextResponse.json({ id });
}

async function runPipelineInBackground(id: string, inputPath: string): Promise<void> {
  try {
    await processJob({
      inputVideo: inputPath,
      referenceAudio: REF_PATH,
      jobDir: jobDir(id),
      jobId: id,
      fontsDir: FONTS_DIR,
      fontName: FONT_NAME,
    });
    await writeStatus(id, { status: 'ready', phase: 'done', filename: path.basename(inputPath) });
  } catch (e) {
    await writeStatus(id, {
      status: 'error',
      filename: path.basename(inputPath),
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

function sanitizeFilename(name: string): string {
  const base = name.replace(/[/\\:*?"<>|]/g, '_');
  return base.endsWith('.mp4') || base.endsWith('.mov') || base.endsWith('.webm') ? base : `${base}.mp4`;
}
