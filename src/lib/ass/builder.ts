import type { CaptionSegment, RenderWord } from '../caption-splitter';

export type ShadowMode = 'solid' | 'blur';

export interface AssConfig {
  videoWidth: number;
  videoHeight: number;
  fontName: string;
  baseFontSize: number;
  outlinePx: number;
  shadowXPx: number;
  shadowYPx: number;
  shadowMode: ShadowMode;     // 'solid' = current hard stroke + drop shadow. 'blur' = soft blurred halo.
  blurPx: number;             // libass blur radius when shadowMode === 'blur'
  dropAnimation: boolean;     // when true, each caption slides down + fades in on entry
  dropAnimationMs: number;    // duration of the drop entry, default 220ms
  dropAnimationOffsetPx: number; // vertical pixels to settle, default round(fontPx * 0.18)
}

const WHITE = 'H00FFFFFF';
const YELLOW = 'H0000D7FF';
const BLACK = 'H00000000';

function secondsToAssTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const cs = Math.round((s - Math.floor(s)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(Math.floor(s)).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function renderWord(w: RenderWord, cfg: AssConfig): string {
  const color = w.role === 'speaker' ? WHITE : YELLOW;
  const finalScale = w.scale * (w.bold ? 1.12 : 1);
  const overrides: string[] = [];
  overrides.push(`\\c&${color}&`);
  overrides.push(`\\3c&${BLACK}&`);
  overrides.push(`\\4c&${BLACK}&`);
  if (cfg.shadowMode === 'blur') {
    // Soft blurred halo: a thin seed border + heavy blur produces a feathered, low-density
    // shadow rather than a hard stroke. \blur applies to both border and shadow in libass.
    const haloBord = Math.max(1, Math.round(cfg.baseFontSize * 0.025));
    overrides.push(`\\bord${haloBord}`);
    overrides.push(`\\blur${cfg.blurPx}`);
  } else {
    overrides.push(`\\bord${cfg.outlinePx}`);
  }
  overrides.push(`\\shad0`);
  overrides.push(`\\xshad${cfg.shadowXPx}`);
  overrides.push(`\\yshad${cfg.shadowYPx}`);
  overrides.push(`\\i1`);
  overrides.push(`\\b1`);
  const pct = Math.round(finalScale * 100);
  overrides.push(`\\fscx${pct}`, `\\fscy${pct}`);
  return `{${overrides.join('')}}${w.text}`;
}

function entryAnimation(cfg: AssConfig): string {
  if (!cfg.dropAnimation) return '';
  // A subtle "half-settled" entry: text starts at ~50% alpha, slightly above its final
  // resting position, and animates to fully opaque + center over the duration. The eye
  // perceives a gentle settle rather than a fade-in from invisible. \alpha&H80& = ~50%
  // transparent at start; \t animates it to opaque (\H00); \move handles the vertical settle.
  const cx = Math.round(cfg.videoWidth / 2);
  const cy = Math.round(cfg.videoHeight / 2);
  const offY = cfg.dropAnimationOffsetPx;
  const ms = cfg.dropAnimationMs;
  return `{\\alpha&H80&\\t(0,${ms},\\alpha&H00&)\\move(${cx},${cy - offY},${cx},${cy},0,${ms})}`;
}

export function buildAss(segments: CaptionSegment[], cfg: AssConfig): string {
  const head = [
    '[Script Info]',
    'Title: AI Captions',
    'ScriptType: v4.00+',
    'WrapStyle: 2',
    `PlayResX: ${cfg.videoWidth}`,
    `PlayResY: ${cfg.videoHeight}`,
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${cfg.fontName},${cfg.baseFontSize},&${WHITE}&,&${WHITE}&,&${BLACK}&,&${BLACK}&,-1,1,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n');

  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const EPS = 0.01;
  const animPrefix = entryAnimation(cfg);
  const events = sorted.map((seg, i) => {
    const next = sorted[i + 1];
    const clampedEnd = next ? Math.min(seg.end, next.start - EPS) : seg.end;
    const safeEnd = Math.max(clampedEnd, seg.start + EPS);
    const text = seg.words.map((w) => renderWord(w, cfg)).join(' ');
    return `Dialogue: 0,${secondsToAssTime(seg.start)},${secondsToAssTime(safeEnd)},Default,,0,0,0,,${animPrefix}${text}`;
  });

  return head + '\n' + events.join('\n') + '\n';
}
