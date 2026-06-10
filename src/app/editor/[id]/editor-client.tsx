'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';

interface WordToken {
  word: string;
  punctuated: string;
  start: number;
  end: number;
  confidence: number;
  speaker: number;
  speakerConfidence?: number;
}
interface TranscriptResult {
  words: WordToken[];
  durationSec: number;
  rawTranscript: string;
}
interface SpeakerMatch { mainSpeakerId: number }
interface NumberRewrite { indices: number[]; to: string }
interface InsertedWord { text: string; role: 'speaker' | 'other' }
interface CaptionStyle { shadowStyle: 'solid' | 'blur'; dropAnimation: boolean }
interface EditsShape {
  speakerOverrides: Record<number, 'speaker' | 'other'>;
  textOverrides: Record<number, string>;
  insertions: Record<number, InsertedWord[]>;
  removals: number[];
  style: CaptionStyle;
}

type EditMode = 'color' | 'edit' | 'add' | 'remove';

// Stable identifier for any rendered item — either a Deepgram source word or an inserted word.
type SourceKey = { kind: 'src'; idx: number };
type InsKey = { kind: 'ins'; after: number; pos: number };
type ItemKey = SourceKey | InsKey;
function keyOf(k: ItemKey): string {
  return k.kind === 'src' ? `s${k.idx}` : `i${k.after}.${k.pos}`;
}
interface RenderWord {
  text: string;
  start: number;
  end: number;
  role: 'speaker' | 'other';
  bold: boolean;
  scale: number;
  sourceIndex: number;
}
interface CaptionSegment { start: number; end: number; words: RenderWord[] }

type JobPhase = 'queued' | 'extract-audio' | 'transcribe' | 'speaker-match' | 'currency-pass' | 'split-segments' | 'render-ass' | 'burn' | 'done';

interface StatePayload {
  id: string;
  status: 'processing' | 'ready' | 'error';
  phase: JobPhase | null;
  phaseStartedAt: number | null;
  startedAt: number | null;
  durationSec: number | null;
  filename: string;
  error?: string;
  transcript: TranscriptResult | null;
  speakers: SpeakerMatch | null;
  numberRewrites: NumberRewrite[] | null;
  emphasis: number[];
  edits: EditsShape;
  segments: CaptionSegment[] | null;
  hasOutput: boolean;
  now: number;
}

const PHASE_ORDER: JobPhase[] = [
  'queued',
  'extract-audio',
  'transcribe',
  'speaker-match',
  'currency-pass',
  'split-segments',
  'render-ass',
  'burn',
  'done',
];

const PHASE_LABELS: Record<JobPhase, string> = {
  'queued': 'Queued',
  'extract-audio': 'Extracting audio',
  'transcribe': 'Transcribing + diarizing',
  'speaker-match': 'Identifying speaker',
  'currency-pass': 'Formatting numbers',
  'split-segments': 'Splitting captions',
  'render-ass': 'Building subtitles',
  'burn': 'Burning into video',
  'done': 'Done',
};

// Estimated phase seconds as a function of video duration. Used to render an honest ETA.
function estimatePhaseSec(phase: JobPhase, durationSec: number | null): number {
  const d = durationSec ?? 60;
  switch (phase) {
    case 'queued': return 1;
    case 'extract-audio': return Math.max(3, d * 0.04);
    case 'transcribe': return Math.max(8, d * 0.35);
    case 'speaker-match': return Math.max(8, d * 0.12);
    case 'currency-pass': return 0.5;
    case 'split-segments': return 0.5;
    case 'render-ass': return 0.5;
    case 'burn': return Math.max(10, d * 0.4);
    case 'done': return 0;
  }
}

export default function EditorClient({ id }: { id: string }) {
  const [state, setState] = useState<StatePayload | null>(null);
  const [edits, setEdits] = useState<EditsShape>({ speakerOverrides: {}, textOverrides: {}, insertions: {}, removals: [], style: { shadowStyle: 'solid', dropAnimation: false } });
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [insertingAfter, setInsertingAfter] = useState<number | null>(null);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'burning'>('idle');
  const [playhead, setPlayhead] = useState(0);
  const [mode, setMode] = useState<EditMode>('color');
  const videoRef = useRef<HTMLVideoElement>(null);
  const pollRef = useRef<number | null>(null);

  const fetchState = useCallback(async () => {
    const r = await fetch(`/api/jobs/${id}/state`, { cache: 'no-store' });
    if (!r.ok) return;
    const data = (await r.json()) as StatePayload;
    setState(data);
    setEdits({
      speakerOverrides: data.edits.speakerOverrides ?? {},
      textOverrides: data.edits.textOverrides ?? {},
      insertions: data.edits.insertions ?? {},
      removals: data.edits.removals ?? [],
      style: {
        shadowStyle: data.edits.style?.shadowStyle === 'blur' ? 'blur' : 'solid',
        dropAnimation: data.edits.style?.dropAnimation === true,
      },
    });
  }, [id]);

  // Initial load + poll while processing.
  useEffect(() => {
    void fetchState();
  }, [fetchState]);

  useEffect(() => {
    if (state?.status === 'processing') {
      pollRef.current = window.setInterval(fetchState, 2000) as unknown as number;
      return () => { if (pollRef.current) window.clearInterval(pollRef.current); };
    }
  }, [state?.status, fetchState]);

  // Video playhead tracking for caption overlay.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onTime = () => setPlayhead(v.currentTime);
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [state?.hasOutput]);

  // Derive role per word index using base speaker label + edits override.
  const wordRole = useCallback((w: WordToken, idx: number): 'speaker' | 'other' => {
    const ov = edits.speakerOverrides[idx];
    if (ov) return ov;
    if (!state?.speakers) return 'other';
    return w.speaker === state.speakers.mainSpeakerId ? 'speaker' : 'other';
  }, [edits, state?.speakers]);

  const currentSegment = useMemo(() => {
    if (!state?.segments) return null;
    return state.segments.find((s) => s.start <= playhead && s.end > playhead) ?? null;
  }, [state?.segments, playhead]);

  const setSpeakerForSelection = useCallback((to: 'speaker' | 'other') => {
    setEdits((prev) => {
      const next = { ...prev, speakerOverrides: { ...prev.speakerOverrides } };
      for (const idx of selection) next.speakerOverrides[idx] = to;
      return next;
    });
  }, [selection]);

  const toggleWord = useCallback((idx: number, shiftKey: boolean) => {
    setSelection((prev) => {
      const next = new Set(prev);
      if (shiftKey && prev.size > 0) {
        // Range select from min existing to idx.
        const ids = [...prev];
        const min = Math.min(...ids, idx);
        const max = Math.max(...ids, idx);
        for (let k = min; k <= max; k++) next.add(k);
      } else {
        if (next.has(idx)) next.delete(idx);
        else next.add(idx);
      }
      return next;
    });
  }, []);

  // Click a SOURCE word (i.e. a Deepgram-originated word).
  const clickSourceWord = useCallback((idx: number, e: React.MouseEvent) => {
    if (editingKey != null) return;
    if (mode === 'remove') {
      // Toggle removal — clicking a removed word restores it.
      setEdits((prev) => {
        const set = new Set(prev.removals);
        if (set.has(idx)) set.delete(idx);
        else set.add(idx);
        return { ...prev, removals: Array.from(set).sort((a, b) => a - b) };
      });
      return;
    }
    if (mode === 'edit') {
      setEditingKey(keyOf({ kind: 'src', idx }));
      setSelection(new Set());
      return;
    }
    if (mode === 'add') return; // Adding happens via the + affordances, not on words.
    // Color mode: shift-click extends selection; bare click flips this word's color.
    if (!e.shiftKey && !e.metaKey && !e.ctrlKey && selection.size === 0) {
      if (!state?.transcript) return;
      const w = state.transcript.words[idx];
      const current = wordRole(w, idx);
      setEdits((prev) => ({ ...prev, speakerOverrides: { ...prev.speakerOverrides, [idx]: current === 'speaker' ? 'other' : 'speaker' } }));
      return;
    }
    toggleWord(idx, e.shiftKey);
  }, [editingKey, mode, selection.size, state?.transcript, wordRole, toggleWord]);

  // Click an INSERTED word.
  const clickInsertedWord = useCallback((afterIdx: number, pos: number) => {
    if (editingKey != null) return;
    const list = edits.insertions[afterIdx] ?? [];
    const w = list[pos];
    if (!w) return;
    if (mode === 'remove') {
      // Delete the inserted word outright (there's no concept of "restore" — it never had a source).
      setEdits((prev) => {
        const next = { ...prev, insertions: { ...prev.insertions } };
        const arr = [...(next.insertions[afterIdx] ?? [])];
        arr.splice(pos, 1);
        if (arr.length === 0) delete next.insertions[afterIdx];
        else next.insertions[afterIdx] = arr;
        return next;
      });
      return;
    }
    if (mode === 'edit') {
      setEditingKey(keyOf({ kind: 'ins', after: afterIdx, pos }));
      setSelection(new Set());
      return;
    }
    if (mode === 'color') {
      setEdits((prev) => {
        const next = { ...prev, insertions: { ...prev.insertions } };
        const arr = [...(next.insertions[afterIdx] ?? [])];
        arr[pos] = { ...arr[pos], role: arr[pos].role === 'speaker' ? 'other' : 'speaker' };
        next.insertions[afterIdx] = arr;
        return next;
      });
    }
  }, [editingKey, mode, edits.insertions]);

  const switchMode = useCallback((to: EditMode) => {
    setMode(to);
    setSelection(new Set());
    setEditingKey(null);
    setInsertingAfter(null);
  }, []);

  const commitSourceTextEdit = useCallback((idx: number, value: string) => {
    setEditingKey(null);
    if (!state?.transcript) return;
    const original = state.transcript.words[idx].punctuated;
    setEdits((prev) => {
      const next = { ...prev, textOverrides: { ...prev.textOverrides } };
      if (value.trim() === original.trim()) delete next.textOverrides[idx];
      else next.textOverrides[idx] = value;
      return next;
    });
  }, [state?.transcript]);

  const commitInsertedTextEdit = useCallback((afterIdx: number, pos: number, value: string) => {
    setEditingKey(null);
    setEdits((prev) => {
      const next = { ...prev, insertions: { ...prev.insertions } };
      const arr = [...(next.insertions[afterIdx] ?? [])];
      const trimmed = value.trim();
      if (!trimmed) {
        arr.splice(pos, 1);
      } else {
        arr[pos] = { ...arr[pos], text: trimmed };
      }
      if (arr.length === 0) delete next.insertions[afterIdx];
      else next.insertions[afterIdx] = arr;
      return next;
    });
  }, []);

  // Commit a NEW insertion (one or more words) after a given source index.
  const commitNewInsertion = useCallback((afterIdx: number, value: string) => {
    setInsertingAfter(null);
    const pieces = value.split(/\s+/).filter(Boolean);
    if (pieces.length === 0) return;
    // Inherit role from the neighbor before the insertion point.
    const inheritRole: 'speaker' | 'other' = (() => {
      if (afterIdx === -1) return 'other';
      if (!state?.transcript) return 'other';
      const w = state.transcript.words[afterIdx];
      return wordRole(w, afterIdx);
    })();
    setEdits((prev) => {
      const next = { ...prev, insertions: { ...prev.insertions } };
      const existing = next.insertions[afterIdx] ?? [];
      next.insertions[afterIdx] = [...existing, ...pieces.map((p) => ({ text: p, role: inheritRole }))];
      return next;
    });
  }, [state?.transcript, wordRole]);

  const save = useCallback(async (burn: boolean) => {
    setSaving(burn ? 'burning' : 'saving');
    try {
      const r = await fetch(`/api/jobs/${id}/edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ edits, burn }),
      });
      if (!r.ok) throw new Error(await r.text());
      await fetchState();
      if (burn && videoRef.current) {
        videoRef.current.src = `/api/jobs/${id}/output?t=${Date.now()}`;
      }
    } finally {
      setSaving('idle');
    }
  }, [edits, fetchState, id]);

  if (!state) {
    return <div className="text-sm text-muted">Loading…</div>;
  }
  if (state.status === 'error') {
    return (
      <div className="card border-red-500/40">
        <div className="font-semibold text-red-400">Processing failed</div>
        <div className="text-sm text-muted mt-1">{state.error}</div>
        <Link href="/" className="btn mt-3">Back</Link>
      </div>
    );
  }
  if (state.status === 'processing' || !state.transcript) {
    return <ProgressView state={state} />;
  }

  const words = state.transcript.words;
  const emphasisSet = new Set(state.emphasis ?? []);

  // Build the flat ordered list of script items: source words interleaved with any user-
  // inserted words after each source index (or before the first word, key = -1). This is what
  // the script panel renders, what the splitter sees, and what we use to group into turns.
  type ScriptItem =
    | { kind: 'src'; idx: number; role: 'speaker' | 'other'; text: string; removed: boolean }
    | { kind: 'ins'; after: number; pos: number; role: 'speaker' | 'other'; text: string };
  const removedSet = new Set(edits.removals);
  const items: ScriptItem[] = [];
  const pushInsertions = (after: number) => {
    const list = edits.insertions?.[after] ?? [];
    for (let p = 0; p < list.length; p++) {
      items.push({ kind: 'ins', after, pos: p, role: list[p].role, text: list[p].text });
    }
  };
  pushInsertions(-1);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const display = edits.textOverrides[i] ?? w.punctuated;
    items.push({ kind: 'src', idx: i, role: wordRole(w, i), text: display, removed: removedSet.has(i) });
    pushInsertions(i);
  }

  // Group consecutive items with the same role into turns. Removed words keep their role for
  // grouping purposes so they don't visually break up the current turn.
  const turns: { role: 'speaker' | 'other'; items: ScriptItem[] }[] = [];
  for (const it of items) {
    const last = turns[turns.length - 1];
    if (last && last.role === it.role) last.items.push(it);
    else turns.push({ role: it.role, items: [it] });
  }

  return (
    <div className="flex flex-col gap-3" style={{ height: 'calc(100vh - 5.5rem)' }}>
      {/* Header bar */}
      <div className="flex items-center justify-between flex-shrink-0 gap-3">
        <div className="min-w-0">
          <h1 className="text-base font-semibold truncate">{state.filename}</h1>
          <div className="text-xs text-muted">{turns.length} turns · {words.length} words</div>
        </div>

        <div className="flex items-center gap-3">
          {/* Mode toggle — segmented control */}
          <div className="inline-flex rounded-md bg-edge p-0.5">
            <button
              type="button"
              onClick={() => switchMode('color')}
              className={`px-3 py-1 text-sm rounded ${mode === 'color' ? 'bg-panel text-text shadow' : 'text-muted hover:text-text'}`}
              aria-pressed={mode === 'color'}
            >
              Color
            </button>
            <button
              type="button"
              onClick={() => switchMode('edit')}
              className={`px-3 py-1 text-sm rounded ${mode === 'edit' ? 'bg-panel text-text shadow' : 'text-muted hover:text-text'}`}
              aria-pressed={mode === 'edit'}
            >
              Edit text
            </button>
            <button
              type="button"
              onClick={() => switchMode('add')}
              className={`px-3 py-1 text-sm rounded ${mode === 'add' ? 'bg-panel text-text shadow' : 'text-muted hover:text-text'}`}
              aria-pressed={mode === 'add'}
            >
              Add words
            </button>
            <button
              type="button"
              onClick={() => switchMode('remove')}
              className={`px-3 py-1 text-sm rounded ${mode === 'remove' ? 'bg-panel text-text shadow' : 'text-muted hover:text-text'}`}
              aria-pressed={mode === 'remove'}
            >
              Remove
            </button>
          </div>

          {mode === 'color' && selection.size > 0 && (
            <>
              <span className="text-xs text-muted">{selection.size} selected</span>
              <button className="btn" onClick={() => setSpeakerForSelection('speaker')}>→ White</button>
              <button className="btn" onClick={() => setSpeakerForSelection('other')}>→ Yellow</button>
              <button className="btn" onClick={() => setSelection(new Set())}>Clear</button>
            </>
          )}

          <StyleControls
            value={edits.style}
            onChange={(next) => setEdits((prev) => ({ ...prev, style: next }))}
          />

          <button className="btn" disabled={saving !== 'idle'} onClick={() => save(false)}>
            {saving === 'saving' ? 'Saving…' : 'Save'}
          </button>
          <button className="btn btn-primary" disabled={saving !== 'idle'} onClick={() => save(true)}>
            {saving === 'burning' ? 'Burning…' : 'Re-burn'}
          </button>
        </div>
      </div>

      {/* Two-column body: video on the left, scrollable script on the right. */}
      <div className="grid gap-3 flex-1 min-h-0 grid-cols-1 lg:grid-cols-[3fr_2fr]">
        <div className="card !p-0 overflow-hidden bg-black flex items-center justify-center relative min-h-0">
          <VideoWithOverlay
            videoRef={videoRef}
            src={state.hasOutput ? `/api/jobs/${id}/output` : undefined}
            currentSegment={currentSegment}
          />
        </div>

        <div className="card !p-0 flex flex-col min-h-0">
          <div className="px-4 py-2 border-b border-edge text-xs text-muted flex items-center justify-between flex-shrink-0">
            <span>Script · each line is one speaker turn</span>
            <span>
              {mode === 'color' && 'Click: flip color · Shift-click: select range'}
              {mode === 'edit' && 'Click any word to edit it · Empty + Enter deletes inserted words'}
              {mode === 'add' && 'Click any + slot to insert words at that point'}
              {mode === 'remove' && 'Click a word to remove it (struck-through) · Click again to restore'}
            </span>
          </div>
          <div className="overflow-y-auto px-4 py-3 leading-relaxed space-y-3 select-none" style={{ fontSize: 16 }}>
            {turns.map((turn, ti) => (
              <p key={ti} className="whitespace-pre-wrap">
                {turn.items.map((it, k) => {
                  const elements: React.ReactNode[] = [];
                  if (it.kind === 'src') {
                    const w = words[it.idx];
                    const isCurrent = !it.removed && playhead >= w.start && playhead < w.end;
                    const overrideText = edits.textOverrides[it.idx];
                    const key = keyOf({ kind: 'src', idx: it.idx });
                    elements.push(
                      <WordSpan
                        key={`w-${key}`}
                        display={it.text}
                        role={it.role}
                        selected={selection.has(it.idx)}
                        isCurrent={isCurrent}
                        isEditing={editingKey === key}
                        hasTextOverride={overrideText != null}
                        hasSpeakerOverride={edits.speakerOverrides[it.idx] != null}
                        emphasized={emphasisSet.has(it.idx)}
                        inserted={false}
                        removed={it.removed}
                        mode={mode}
                        onClick={(e) => clickSourceWord(it.idx, e)}
                        onCommit={(val) => commitSourceTextEdit(it.idx, val)}
                        onCancel={() => setEditingKey(null)}
                        onSeek={() => { if (videoRef.current) videoRef.current.currentTime = w.start; }}
                      />
                    );
                    if (mode === 'add') {
                      elements.push(
                        <InsertSlot
                          key={`ins-${key}`}
                          active={insertingAfter === it.idx}
                          onOpen={() => setInsertingAfter(it.idx)}
                          onCommit={(val) => commitNewInsertion(it.idx, val)}
                          onCancel={() => setInsertingAfter(null)}
                        />
                      );
                    }
                  } else {
                    const key = keyOf({ kind: 'ins', after: it.after, pos: it.pos });
                    elements.push(
                      <WordSpan
                        key={`w-${key}`}
                        display={it.text}
                        role={it.role}
                        selected={false}
                        isCurrent={false}
                        isEditing={editingKey === key}
                        hasTextOverride={false}
                        hasSpeakerOverride={false}
                        emphasized={false}
                        inserted
                        removed={false}
                        mode={mode}
                        onClick={() => clickInsertedWord(it.after, it.pos)}
                        onCommit={(val) => commitInsertedTextEdit(it.after, it.pos, val)}
                        onCancel={() => setEditingKey(null)}
                        onSeek={() => {}}
                      />
                    );
                    if (mode === 'add') {
                      elements.push(
                        <InsertSlot
                          key={`ins-${key}`}
                          active={insertingAfter === it.after && false /* never repaint as active after an ins */}
                          onOpen={() => setInsertingAfter(it.after)}
                          onCommit={(val) => commitNewInsertion(it.after, val)}
                          onCancel={() => setInsertingAfter(null)}
                        />
                      );
                    }
                  }
                  return (
                    <span key={k}>
                      {elements}
                      {k < turn.items.length - 1 ? ' ' : ''}
                    </span>
                  );
                })}
              </p>
            ))}
            {mode === 'add' && (
              <div className="text-xs text-muted">
                Insertion times are derived from the surrounding words. New words inherit the speaker color of the word before them — switch to Color mode to flip.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function WordSpan(props: {
  display: string;
  role: 'speaker' | 'other';
  selected: boolean;
  isCurrent: boolean;
  isEditing: boolean;
  hasTextOverride: boolean;
  hasSpeakerOverride: boolean;
  emphasized: boolean;
  inserted: boolean;
  removed: boolean;
  mode: EditMode;
  onClick: (e: React.MouseEvent) => void;
  onCommit: (value: string) => void;
  onCancel: () => void;
  onSeek: () => void;
}) {
  const [draft, setDraft] = useState(props.display);
  useEffect(() => { setDraft(props.display); }, [props.display, props.isEditing]);

  if (props.isEditing) {
    return (
      <input
        autoFocus
        className="bg-edge text-text rounded px-1 outline-none border border-accent"
        style={{ width: `${Math.max(3, draft.length)}ch` }}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => props.onCommit(draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); props.onCommit(draft); }
          if (e.key === 'Escape') { e.preventDefault(); props.onCancel(); }
        }}
      />
    );
  }

  const cls = [
    'px-1 rounded cursor-pointer transition-colors',
    props.removed ? 'line-through text-muted/70 opacity-60' : props.role === 'speaker' ? 'text-white' : 'text-accent',
    props.emphasized && !props.removed ? 'font-bold' : '',
    props.selected ? 'bg-blue-500/30 ring-1 ring-blue-400' : '',
    props.isCurrent ? 'underline underline-offset-4 decoration-2' : '',
    props.hasTextOverride && !props.removed ? 'italic' : '',
    props.hasSpeakerOverride && !props.removed ? 'ring-1 ring-edge' : '',
    props.inserted ? 'ring-1 ring-emerald-400/60 bg-emerald-400/10' : '',
    props.mode === 'edit' ? 'hover:bg-edge' : '',
    props.mode === 'remove' ? 'hover:bg-red-500/20' : '',
  ].filter(Boolean).join(' ');

  const title = props.removed
    ? 'Removed — click again to restore'
    : props.inserted
    ? (props.mode === 'edit' ? 'Click to edit · Empty + Enter to delete' : props.mode === 'remove' ? 'Click to delete' : 'Inserted word — Color mode flips it · Edit mode edits it')
    : props.mode === 'edit'
      ? 'Click to edit text · Middle-click: seek video'
      : props.mode === 'remove'
        ? 'Click to remove from captions'
        : 'Click: toggle color · Shift-click: select range · Middle-click: seek video';

  return (
    <span
      className={cls}
      onClick={props.onClick}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); props.onSeek(); } }}
      title={title}
    >
      {props.display}
    </span>
  );
}

function StyleControls(props: {
  value: CaptionStyle;
  onChange: (next: CaptionStyle) => void;
}) {
  return (
    <div className="flex items-center gap-2 border-l border-edge pl-3 ml-1">
      <div className="text-xs text-muted mr-1">Style</div>
      <div className="inline-flex rounded-md bg-edge p-0.5" title="Caption shadow style. Changes apply on Re-burn.">
        <button
          type="button"
          onClick={() => props.onChange({ ...props.value, shadowStyle: 'solid' })}
          className={`px-2 py-1 text-xs rounded ${props.value.shadowStyle === 'solid' ? 'bg-panel text-text shadow' : 'text-muted hover:text-text'}`}
          aria-pressed={props.value.shadowStyle === 'solid'}
        >
          Stroke
        </button>
        <button
          type="button"
          onClick={() => props.onChange({ ...props.value, shadowStyle: 'blur' })}
          className={`px-2 py-1 text-xs rounded ${props.value.shadowStyle === 'blur' ? 'bg-panel text-text shadow' : 'text-muted hover:text-text'}`}
          aria-pressed={props.value.shadowStyle === 'blur'}
        >
          Blurred
        </button>
      </div>
      <label
        className="inline-flex items-center gap-1.5 cursor-pointer text-xs text-muted hover:text-text"
        title="Each caption drops down and fades in on entry."
      >
        <input
          type="checkbox"
          className="accent-accent"
          checked={props.value.dropAnimation}
          onChange={(e) => props.onChange({ ...props.value, dropAnimation: e.target.checked })}
        />
        Drop-in
      </label>
    </div>
  );
}

function InsertSlot(props: {
  active: boolean;
  onOpen: () => void;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState('');
  useEffect(() => { if (!props.active) setDraft(''); }, [props.active]);

  if (props.active) {
    return (
      <input
        autoFocus
        placeholder="type words to add…"
        className="mx-1 bg-edge text-text rounded px-2 py-0.5 outline-none border border-accent text-sm align-baseline"
        style={{ width: `${Math.max(14, draft.length + 4)}ch` }}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => { if (draft.trim()) props.onCommit(draft); else props.onCancel(); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); props.onCommit(draft); }
          if (e.key === 'Escape') { e.preventDefault(); props.onCancel(); }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={props.onOpen}
      className="mx-0.5 inline-flex items-center justify-center w-5 h-5 rounded-full bg-edge/60 hover:bg-emerald-400/40 text-muted hover:text-emerald-200 text-xs align-baseline transition-colors"
      title="Insert words here"
      aria-label="Insert words"
    >
      +
    </button>
  );
}

function ProgressView({ state }: { state: StatePayload }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 500);
    return () => clearInterval(t);
  }, []);
  // tick keeps elapsed/ETA fresh between polls.
  void tick;

  const currentPhase: JobPhase = state.phase ?? 'queued';
  const currentIdx = PHASE_ORDER.indexOf(currentPhase);
  const totalEst = PHASE_ORDER.slice(0, -1).reduce((s, p) => s + estimatePhaseSec(p, state.durationSec), 0);
  const completedEst = PHASE_ORDER.slice(0, Math.max(0, currentIdx)).reduce(
    (s, p) => s + estimatePhaseSec(p, state.durationSec),
    0,
  );
  const phaseElapsedSec = state.phaseStartedAt ? Math.max(0, (Date.now() - state.phaseStartedAt) / 1000) : 0;
  const phaseEstSec = estimatePhaseSec(currentPhase, state.durationSec);
  const partial = Math.min(phaseElapsedSec, phaseEstSec);
  const elapsedTotal = completedEst + partial;
  const pct = Math.min(100, Math.round((elapsedTotal / Math.max(1, totalEst)) * 100));
  const etaSec = Math.max(0, totalEst - elapsedTotal);
  const elapsedReal = state.startedAt ? Math.max(0, (Date.now() - state.startedAt) / 1000) : 0;

  return (
    <div className="card space-y-4">
      <div>
        <div className="text-xs uppercase tracking-wide text-muted">Processing</div>
        <div className="text-lg font-semibold mt-1">{state.filename}</div>
      </div>
      <div>
        <div className="h-2 rounded bg-edge overflow-hidden">
          <div
            className="h-full bg-accent transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="flex justify-between text-xs text-muted mt-2">
          <span>{pct}%</span>
          <span>~{formatSec(etaSec)} left · {formatSec(elapsedReal)} elapsed</span>
        </div>
      </div>
      <ul className="space-y-2">
        {PHASE_ORDER.slice(0, -1).map((p, i) => {
          const status = i < currentIdx ? 'done' : i === currentIdx ? 'active' : 'pending';
          return (
            <li key={p} className="flex items-center gap-3 text-sm">
              <PhaseIcon status={status} />
              <span className={status === 'done' ? 'text-muted line-through' : status === 'active' ? 'text-text' : 'text-muted'}>
                {PHASE_LABELS[p]}
              </span>
              {status === 'active' && (
                <span className="text-xs text-muted ml-auto">{formatSec(phaseElapsedSec)} / ~{formatSec(phaseEstSec)}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function PhaseIcon({ status }: { status: 'done' | 'active' | 'pending' }) {
  if (status === 'done') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="text-emerald-400">
        <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
        <path d="M4.5 8.5l2.5 2L11.5 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (status === 'active') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" className="text-accent animate-spin">
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="20 12" />
      </svg>
    );
  }
  return <span className="w-4 h-4 rounded-full border border-edge" />;
}

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

function VideoWithOverlay(props: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  src: string | undefined;
  currentSegment: CaptionSegment | null;
}) {
  // Overlay intentionally not rendered — the captions are baked into the burned mp4.
  void props.currentSegment;
  return (
    <div className="relative w-full h-full flex items-center justify-center">
      {props.src ? (
        <video
          ref={props.videoRef}
          controls
          className="max-h-full max-w-full w-auto h-auto"
          src={props.src}
        />
      ) : (
        <div className="text-muted text-sm p-12 text-center">
          No burned output yet — click <b>Re-burn</b> to render with the current edits.
        </div>
      )}
    </div>
  );
}
