import type { WordToken } from '../deepgram/transcribe';
import type { NumberRewrite } from '../currency';
import type { JobEdits } from '../edits';

export interface RenderWord {
  text: string;
  start: number;
  end: number;
  role: 'speaker' | 'other';
  bold: boolean;
  italic: boolean;
  scale: number;
  forceFrame: boolean;
  // Provenance: which Deepgram word index this RenderWord came from.
  // For currency rewrites or text overrides that span multiple original words, this is the
  // first source index. Used by the editor to map UI selections back to underlying transcript words.
  sourceIndex: number;
  // For user-inserted words only: which entry in edits.insertions[afterIndex] this came from.
  // Lets the editor map the rendered word back to its insertion slot for further edits/deletion.
  insertion?: { afterIndex: number; pos: number };
}

export interface CaptionSegment {
  start: number;
  end: number;
  words: RenderWord[];
}

export interface SplitterConfig {
  videoWidthPx: number;
  sidePaddingPct: number;
  baseFontPx: number;
  charWidthFactor: number;
  maxSegmentWords: number;
}

export const DEFAULT_CONFIG: SplitterConfig = {
  videoWidthPx: 1080,
  sidePaddingPct: 0.077,
  baseFontPx: 82,
  charWidthFactor: 0.66,
  maxSegmentWords: 5,
};

const CHAR_W: Record<string, number> = {
  i: 0.32, l: 0.32, I: 0.4, '!': 0.32, '.': 0.32, ',': 0.32, "'": 0.28, ':': 0.3, ';': 0.3, ' ': 0.36,
  j: 0.36, f: 0.44, t: 0.44, r: 0.48, '"': 0.48,
  m: 0.95, w: 0.9, M: 1.0, W: 1.05,
};

function charUnits(c: string): number {
  if (CHAR_W[c] != null) return CHAR_W[c];
  if (/[A-Z0-9$%]/.test(c)) return 0.72;
  return 0.6;
}

export function measureWordsPx(words: RenderWord[], baseFontPx: number): number {
  let total = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const scale = w.scale * (w.bold ? 1.12 : 1);
    let unit = 0;
    for (const ch of w.text) unit += charUnits(ch);
    total += unit * scale;
    if (i < words.length - 1) total += charUnits(' ');
  }
  return total * baseFontPx;
}

function estimateWidthPx(words: RenderWord[], cfg: SplitterConfig): number {
  return measureWordsPx(words, cfg.baseFontPx);
}

export interface BuildOpts {
  words: WordToken[];
  mainSpeakerId: number;
  edits: JobEdits;
  numberRewrites: NumberRewrite[];
  // Source-word indices to render with emphasis (bold = scale 1.12 in the ASS renderer).
  emphasis?: number[];
}

/**
 * Build the per-word render list. Applies (in priority order):
 *   1. Number rewrites (currency / percent) — collapse a contiguous run into one atomic token.
 *   2. Text overrides (user-supplied edits) — may add or remove words; expanded to multiple RenderWords with proportional timing.
 *   3. Speaker overrides (user-supplied edits) — set role per source word.
 *   4. Inserted words (user-supplied) — synthetic words injected after a given source index, with derived timing.
 *   5. Otherwise use Deepgram's word + speaker label.
 */
export function buildRenderWords(opts: BuildOpts): RenderWord[] {
  const { words, mainSpeakerId, edits, numberRewrites } = opts;
  const emphasisSet = new Set(opts.emphasis ?? []);

  const numberByHead = new Map<number, NumberRewrite>();
  for (const r of numberRewrites) {
    if (!r.indices.length) continue;
    numberByHead.set(r.indices[0], r);
  }
  // Source indices consumed by a number rewrite (so we skip them when iterating).
  const consumedByNumber = new Set<number>();
  for (const r of numberRewrites) for (const i of r.indices) consumedByNumber.add(i);

  const roleFromOverride = (idx: number, baseSpeakerId: number): 'speaker' | 'other' => {
    const ov = edits.speakerOverrides?.[idx];
    if (ov === 'speaker' || ov === 'other') return ov;
    return baseSpeakerId === mainSpeakerId ? 'speaker' : 'other';
  };

  const insertions = edits.insertions ?? {};
  const removed = new Set(edits.removals ?? []);

  const out: RenderWord[] = [];

  // Insertions keyed at -1 go BEFORE the first source word.
  emitInsertions(out, insertions, -1, words, 0);

  for (let i = 0; i < words.length; i++) {
    if (removed.has(i)) {
      // Removed by user — don't emit the word itself, but still emit insertions tied to it
      // so the user's added words anchored at this point still appear.
      emitInsertions(out, insertions, i, words, i + 1);
      continue;
    }
    if (consumedByNumber.has(i) && !numberByHead.has(i)) {
      // Tail of a number rewrite — but still allow insertions after this index.
      emitInsertions(out, insertions, i, words, i + 1);
      continue;
    }

    const baseWord = words[i];

    // Number rewrite — single atomic token across the indices in the rewrite.
    if (numberByHead.has(i)) {
      const r = numberByHead.get(i)!;
      const last = r.indices[r.indices.length - 1];
      out.push({
        text: r.to,
        start: words[i].start,
        end: words[last].end,
        role: roleFromOverride(i, baseWord.speaker),
        bold: true,
        italic: false,
        scale: 1,
        forceFrame: false,
        sourceIndex: i,
      });
      emitInsertions(out, insertions, i, words, i + 1);
      continue;
    }

    // Text override — may be multi-word; expand into proportional pieces.
    const override = edits.textOverrides?.[i];
    if (override != null) {
      const pieces = override.split(/\s+/).filter(Boolean);
      if (pieces.length > 0) {
        const dur = Math.max(0.04, baseWord.end - baseWord.start);
        const piece = dur / pieces.length;
        const role = roleFromOverride(i, baseWord.speaker);
        for (let k = 0; k < pieces.length; k++) {
          out.push({
            text: pieces[k],
            start: baseWord.start + piece * k,
            end: baseWord.start + piece * (k + 1),
            role,
            // Carry emphasis on the FIRST piece only — applying to all pieces would create
            // 3+ consecutive bolds which the renderer treats as a cluster.
            bold: k === 0 ? emphasisSet.has(i) : false,
            italic: false,
            scale: 1,
            forceFrame: false,
            sourceIndex: i,
          });
        }
      }
      emitInsertions(out, insertions, i, words, i + 1);
      continue;
    }

    // Default — use Deepgram word as-is.
    out.push({
      text: baseWord.punctuated,
      start: baseWord.start,
      end: baseWord.end,
      role: roleFromOverride(i, baseWord.speaker),
      bold: emphasisSet.has(i),
      italic: false,
      scale: 1,
      forceFrame: false,
      sourceIndex: i,
    });
    emitInsertions(out, insertions, i, words, i + 1);
  }

  return out;
}

/**
 * Emit user-inserted words after a given source index, with derived timing.
 * Each inserted word gets ~0.25s of screen time, clipped to fit in the gap before the next
 * source word's start (so insertions never push real audio off-time). When inserting at
 * index -1, the words go at t=0.
 */
function emitInsertions(
  out: RenderWord[],
  insertions: Record<number, { text: string; role: 'speaker' | 'other' }[]>,
  afterIndex: number,
  words: { start: number; end: number }[],
  nextSourceIndex: number,
): void {
  const list = insertions[afterIndex] ?? [];
  if (list.length === 0) return;
  const baseStart = afterIndex === -1 ? Math.max(0, (words[0]?.start ?? 0) - 0.5) : words[afterIndex].end;
  const nextStart = nextSourceIndex < words.length ? words[nextSourceIndex].start : baseStart + list.length * 0.35;
  const gap = Math.max(0.15, nextStart - baseStart);
  const perWord = Math.min(0.5, gap / list.length);
  for (let k = 0; k < list.length; k++) {
    const start = baseStart + perWord * k;
    const end = start + perWord;
    out.push({
      text: list[k].text,
      start,
      end,
      role: list[k].role,
      bold: false,
      italic: false,
      scale: 1,
      forceFrame: false,
      sourceIndex: Math.max(0, afterIndex),
      insertion: { afterIndex, pos: k },
    });
  }
}

export function splitIntoSegments(words: RenderWord[], cfg: SplitterConfig = DEFAULT_CONFIG): CaptionSegment[] {
  const maxWidthPx = cfg.videoWidthPx * (1 - 2 * cfg.sidePaddingPct);
  // Defense: any single RenderWord wider than max gets split on whitespace.
  words = words.flatMap((w) => splitOversizedWord(w, cfg, maxWidthPx));
  const segs: CaptionSegment[] = [];
  let buf: RenderWord[] = [];

  const flush = () => {
    if (buf.length === 0) return;
    segs.push({ start: buf[0].start, end: buf[buf.length - 1].end, words: buf });
    buf = [];
  };

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    // Role change always flushes (speaker color switch).
    if (buf.length > 0 && buf[0].role !== w.role) flush();
    if (w.forceFrame) {
      flush();
      segs.push({ start: w.start, end: w.end, words: [w] });
      continue;
    }
    const widthOk = estimateWidthPx([...buf, w], cfg) <= maxWidthPx;
    if (widthOk) {
      buf.push(w);
    } else {
      flush();
      buf.push(w);
      if (estimateWidthPx([w], cfg) > maxWidthPx) flush();
    }
    if (buf.length >= cfg.maxSegmentWords) flush();
    if (isSentenceEnd(w.text)) flush();
  }
  flush();

  // Final invariant: never ship a segment wider than maxWidthPx.
  for (const s of segs) {
    const w = measureWordsPx(s.words, cfg.baseFontPx);
    if (w > maxWidthPx + 1) {
      throw new Error(
        `Caption segment exceeds maxWidthPx (${w.toFixed(0)} > ${maxWidthPx.toFixed(0)}): "${s.words.map((x) => x.text).join(' ')}"`
      );
    }
  }
  return segs;
}

const SENTENCE_END_RE = /[.!?]["')\]]?$/;
function isSentenceEnd(text: string): boolean {
  return SENTENCE_END_RE.test(text);
}

function splitOversizedWord(w: RenderWord, cfg: SplitterConfig, maxWidthPx: number): RenderWord[] {
  if (measureWordsPx([w], cfg.baseFontPx) <= maxWidthPx) return [w];
  const pieces = w.text.split(/\s+/).filter(Boolean);
  if (pieces.length <= 1) return [w];
  const dur = Math.max(0.04, w.end - w.start);
  const piece = dur / pieces.length;
  const out: RenderWord[] = [];
  for (let k = 0; k < pieces.length; k++) {
    out.push({
      ...w,
      text: pieces[k],
      start: w.start + piece * k,
      end: w.start + piece * (k + 1),
      bold: k === 0 ? w.bold : false,
      forceFrame: false,
    });
  }
  return out;
}
