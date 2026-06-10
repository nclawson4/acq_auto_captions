'use client';

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

type UploadState =
  | { kind: 'idle' }
  | { kind: 'uploading'; pct: number; loaded: number; total: number; filename: string }
  | { kind: 'finalizing'; filename: string }
  | { kind: 'error'; message: string };

export default function UploadCard() {
  const [state, setState] = useState<UploadState>({ kind: 'idle' });
  const [isDrag, setIsDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const submit = useCallback((file: File) => {
    setState({ kind: 'uploading', pct: 0, loaded: 0, total: file.size, filename: file.name });
    const form = new FormData();
    form.append('video', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.round((e.loaded / e.total) * 100);
      setState({ kind: 'uploading', pct, loaded: e.loaded, total: e.total, filename: file.name });
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const { id } = JSON.parse(xhr.responseText) as { id: string };
          setState({ kind: 'finalizing', filename: file.name });
          router.push(`/editor/${id}`);
        } catch {
          setState({ kind: 'error', message: 'Bad server response' });
        }
      } else {
        setState({ kind: 'error', message: xhr.responseText || `Upload failed (${xhr.status})` });
      }
    };
    xhr.onerror = () => setState({ kind: 'error', message: 'Network error during upload' });
    xhr.send(form);
  }, [router]);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDrag(false);
    const file = e.dataTransfer.files?.[0];
    if (file) submit(file);
  }, [submit]);

  const onPick = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) submit(file);
  }, [submit]);

  const busy = state.kind === 'uploading' || state.kind === 'finalizing';

  return (
    <div
      onDragOver={(e) => { if (busy) return; e.preventDefault(); setIsDrag(true); }}
      onDragLeave={() => setIsDrag(false)}
      onDrop={busy ? undefined : onDrop}
      onClick={busy ? undefined : () => inputRef.current?.click()}
      className={`card ${busy ? '' : 'cursor-pointer'} text-center !py-10 border-dashed transition ${isDrag ? 'border-accent bg-edge/30' : busy ? '' : 'hover:border-accent'}`}
    >
      <input ref={inputRef} type="file" accept="video/mp4,video/quicktime,video/webm" className="hidden" onChange={onPick} />

      {state.kind === 'idle' && (
        <div>
          <div className="text-lg font-semibold">Drop a video here, or click to choose</div>
          <div className="text-sm text-muted mt-1">MP4 / MOV / WebM · processing takes ~30-60s for a 1-2 minute clip</div>
        </div>
      )}

      {state.kind === 'uploading' && (
        <div className="space-y-3">
          <div>
            <div className="text-base font-semibold">Uploading {state.filename}</div>
            <div className="text-xs text-muted mt-1 mono">
              {formatBytes(state.loaded)} of {formatBytes(state.total)}
            </div>
          </div>
          <div className="h-2 rounded bg-edge overflow-hidden mx-auto max-w-md">
            <div className="h-full bg-accent transition-all duration-100" style={{ width: `${state.pct}%` }} />
          </div>
          <div className="text-xs text-muted">{state.pct}%</div>
        </div>
      )}

      {state.kind === 'finalizing' && (
        <div className="space-y-2">
          <div className="text-base font-semibold">Upload complete · starting pipeline…</div>
          <div className="text-xs text-muted">Redirecting to editor…</div>
        </div>
      )}

      {state.kind === 'error' && (
        <div className="space-y-2">
          <div className="text-base font-semibold text-red-400">Upload failed</div>
          <div className="text-xs text-muted">{state.message}</div>
          <button type="button" onClick={(e) => { e.stopPropagation(); setState({ kind: 'idle' }); }} className="btn mt-2">Try again</button>
        </div>
      )}
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
