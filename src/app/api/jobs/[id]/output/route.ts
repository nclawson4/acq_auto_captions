import { NextResponse, type NextRequest } from 'next/server';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { jobDir } from '@/lib/jobs/store';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const file = path.join(jobDir(id), 'output.mp4');
  if (!existsSync(file)) return new NextResponse('not found', { status: 404 });
  const stat = statSync(file);
  const stream = createReadStream(file);
  return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Length': String(stat.size),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    },
  });
}
