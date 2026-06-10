import Link from 'next/link';
import { listJobs } from '@/lib/jobs/store';
import UploadCard from './upload-card';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const jobs = await listJobs();
  const recent = jobs.slice(0, 5);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Caption a video</h1>
        <p className="text-sm text-muted">Upload a short video. We transcribe + diarize, then drop you into the editor.</p>
      </div>

      <UploadCard />

      <div>
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-semibold text-muted uppercase tracking-wide">Recent</h2>
          {jobs.length > 5 && <Link href="/dashboard" className="text-sm text-muted underline">View all</Link>}
        </div>
        {recent.length === 0 ? (
          <div className="text-sm text-muted">No jobs yet.</div>
        ) : (
          <div className="grid gap-2">
            {recent.map((j) => (
              <Link
                key={j.id}
                href={`/editor/${j.id}`}
                className="card flex items-center gap-4 hover:border-accent transition !py-3"
              >
                <div className="flex-1">
                  <div className="font-medium">{j.filename ?? j.id}</div>
                  <div className="text-xs text-muted">
                    {j.segments ?? '-'} segments · {j.updatedAt ? new Date(j.updatedAt).toLocaleString() : ''}
                  </div>
                </div>
                <StatusBadge status={j.status} />
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: 'processing' | 'ready' | 'error' }) {
  const cls = {
    processing: 'bg-yellow-500/20 text-yellow-300',
    ready: 'bg-emerald-500/20 text-emerald-300',
    error: 'bg-red-500/20 text-red-300',
  }[status];
  return <span className={`text-xs rounded px-2 py-1 ${cls}`}>{status}</span>;
}
