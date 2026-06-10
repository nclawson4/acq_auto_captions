import { NextResponse, type NextRequest } from 'next/server';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const REF_PATH = path.join(process.cwd(), 'evals', 'golden', 'reference-alex.mp3');

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const file = form.get('audio');
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.redirect(new URL('/settings?error=no-file', req.url), { status: 303 });
  }
  const buf = Buffer.from(await file.arrayBuffer());
  await mkdir(path.dirname(REF_PATH), { recursive: true });
  await writeFile(REF_PATH, buf);
  // Bust the resemblyzer cache so it re-embeds on next run
  // (cache key is sha256(buf); a new file produces a new key automatically)
  return NextResponse.redirect(new URL('/settings?ok=1', req.url), { status: 303 });
}
