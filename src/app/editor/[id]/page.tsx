import { notFound } from 'next/navigation';
import { existsSync } from 'node:fs';
import { jobDir } from '@/lib/jobs/store';
import EditorClient from './editor-client';

export const dynamic = 'force-dynamic';

export default async function EditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!existsSync(jobDir(id))) notFound();
  return <EditorClient id={id} />;
}
