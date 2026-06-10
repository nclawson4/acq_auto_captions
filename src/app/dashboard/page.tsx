import Link from 'next/link';
import { listJobs } from '@/lib/jobs/store';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const jobs = await listJobs();
  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Jobs</h1>
          <p className="text-sm text-muted">All processed videos.</p>
        </div>
        <Link href="/" className="btn btn-primary">+ New upload</Link>
      </div>

      {jobs.length === 0 ? (
        <div className="card text-muted text-sm">No jobs yet.</div>
      ) : (
        <div className="grid gap-2">
          {jobs.map((j) => (
            <Link key={j.id} href={`/editor/${j.id}`} className="card flex items-center gap-4 hover:border-accent transition !py-3">
              <div className="flex-1">
                <div className="font-medium">{j.filename ?? j.id}</div>
                <div className="text-xs text-muted">
                  {j.segments ?? '-'} segments · {j.costUsd != null ? `$${j.costUsd.toFixed(4)}` : '-'} · {j.updatedAt ? new Date(j.updatedAt).toLocaleString() : ''}
                </div>
              </div>
              <span className={`text-xs rounded px-2 py-1 ${j.status === 'ready' ? 'bg-emerald-500/20 text-emerald-300' : j.status === 'error' ? 'bg-red-500/20 text-red-300' : 'bg-yellow-500/20 text-yellow-300'}`}>
                {j.status}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
