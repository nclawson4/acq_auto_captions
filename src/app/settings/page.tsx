import { existsSync } from 'node:fs';
import path from 'node:path';

const REF_PATH = path.join(process.cwd(), 'evals', 'golden', 'reference-alex.mp3');

export default function SettingsPage() {
  const hasRef = existsSync(REF_PATH);
  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-muted">Configure the known speaker (the creator) and runtime options.</p>
      </div>

      <div className="card space-y-3">
        <h2 className="font-semibold">Reference audio</h2>
        <p className="text-sm text-muted">
          A clean 30–60 s clip of just the creator&apos;s voice. The pipeline computes a voice embedding from this clip and matches it against diarized clusters in each video.
        </p>
        <div className="flex items-center gap-3">
          <div className={`h-2 w-2 rounded-full ${hasRef ? 'bg-emerald-400' : 'bg-yellow-400'}`} />
          <span className="text-sm">
            {hasRef ? <>Loaded: <code className="mono text-text">{path.basename(REF_PATH)}</code></> : 'No reference audio yet.'}
          </span>
        </div>
        <form action="/api/settings/reference" method="post" encType="multipart/form-data" className="space-y-3">
          <input type="file" name="audio" accept="audio/*" className="block w-full text-sm" />
          <button className="btn btn-primary" type="submit">Upload &amp; replace</button>
        </form>
      </div>

      <div className="card space-y-3">
        <h2 className="font-semibold">Style</h2>
        <ul className="text-sm text-muted space-y-1">
          <li>Font: <span className="text-text mono">Inter Display Black Italic</span></li>
          <li>Speaker color: <span className="mono text-speaker">#FFFFFF</span></li>
          <li>Other color: <span className="mono text-accent">#FFD400</span></li>
          <li>Side padding: <span className="text-text mono">7.7% per side</span></li>
          <li>Emphasis: scale 1.12×, min 1 per 2 segments, max 1 per segment</li>
          <li>Single-word frame: scale 1.45×, triggered by pause + discourse opener</li>
        </ul>
      </div>
    </div>
  );
}
