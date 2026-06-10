import { NextResponse, type NextRequest } from 'next/server';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { jobDir, readStatus, writeStatus } from '@/lib/jobs/store';
import { jobFiles, renderJob, saveEdits } from '@/lib/workflow/pipeline';
import type { JobEdits, SpeakerRole } from '@/lib/edits';

export const maxDuration = 600;

const FONTS_DIR = path.join(process.cwd(), 'assets', 'fonts');
const FONT_NAME = 'Century Gothic';

interface EditPayload {
  edits: JobEdits;
  burn?: boolean; // when true, re-burn the mp4; otherwise just save + regenerate segments.json
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const dir = jobDir(id);
  if (!existsSync(dir)) return NextResponse.json({ error: 'not-found' }, { status: 404 });

  let body: EditPayload;
  try {
    body = (await req.json()) as EditPayload;
  } catch {
    return NextResponse.json({ error: 'invalid-json' }, { status: 400 });
  }
  if (!body?.edits) return NextResponse.json({ error: 'missing-edits' }, { status: 400 });
  const cleaned = sanitizeEdits(body.edits);
  await saveEdits(dir, cleaned);

  const status = await readStatus(id);
  const filename = status?.filename ?? 'input.mp4';

  if (body.burn) {
    await writeStatus(id, { status: 'processing', filename });
    try {
      const r = await renderJob({
        jobDir: dir,
        inputVideoBasename: filename,
        fontsDir: FONTS_DIR,
        fontName: FONT_NAME,
      });
      await writeStatus(id, { status: 'ready', filename });
      return NextResponse.json({ ok: true, burned: true, segments: r.segments.length });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await writeStatus(id, { status: 'error', filename, error });
      return NextResponse.json({ error }, { status: 500 });
    }
  }

  // Save-only path: regenerate ASS + segments without re-burning the video.
  // (The editor's browser-side caption overlay renders from segments.json.)
  try {
    const files = jobFiles(dir, filename);
    if (!existsSync(files.transcript)) return NextResponse.json({ error: 'no-transcript' }, { status: 409 });
    // We still want segments.json to refresh so the overlay shows the edits without a burn.
    // Use a stripped renderInternal-equivalent here.
    const { renderSegmentsOnly } = await import('@/lib/workflow/pipeline-utils');
    const segCount = await renderSegmentsOnly(dir, filename);
    return NextResponse.json({ ok: true, burned: false, segments: segCount });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

function sanitizeEdits(input: JobEdits): JobEdits {
  const speakerOverrides: Record<number, SpeakerRole> = {};
  for (const [k, v] of Object.entries(input.speakerOverrides ?? {})) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0) continue;
    if (v === 'speaker' || v === 'other') speakerOverrides[idx] = v;
  }
  const textOverrides: Record<number, string> = {};
  for (const [k, v] of Object.entries(input.textOverrides ?? {})) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0) continue;
    if (typeof v === 'string') textOverrides[idx] = v;
  }
  const insertions: Record<number, { text: string; role: SpeakerRole }[]> = {};
  for (const [k, v] of Object.entries(input.insertions ?? {})) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < -1) continue;
    if (!Array.isArray(v)) continue;
    const list = v
      .filter((x): x is { text: string; role: SpeakerRole } =>
        x != null &&
        typeof (x as { text?: unknown }).text === 'string' &&
        (((x as { role?: unknown }).role === 'speaker') || ((x as { role?: unknown }).role === 'other'))
      )
      .map((x) => ({ text: x.text.trim(), role: x.role }))
      .filter((x) => x.text.length > 0);
    if (list.length > 0) insertions[idx] = list;
  }
  const removals = Array.from(new Set(
    (Array.isArray(input.removals) ? input.removals : [])
      .map((x) => Number(x))
      .filter((n) => Number.isInteger(n) && n >= 0)
  )).sort((a, b) => a - b);
  const rawStyle = (input as { style?: { shadowStyle?: unknown; dropAnimation?: unknown } }).style;
  const style = {
    shadowStyle: (rawStyle?.shadowStyle === 'blur' ? 'blur' : 'solid') as 'solid' | 'blur',
    dropAnimation: rawStyle?.dropAnimation === true,
  };
  return { speakerOverrides, textOverrides, insertions, removals, style };
}
