import type { CaptionSegment, RenderWord } from '../caption-splitter';

export interface AssConfig {
  videoWidth: number;
  videoHeight: number;
  fontName: string;
  baseFontSize: number;
  outlinePx: number;
  shadowXPx: number;
  shadowYPx: number;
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
  overrides.push(`\\bord${cfg.outlinePx}`);
  overrides.push(`\\shad0`);
  overrides.push(`\\xshad${cfg.shadowXPx}`);
  overrides.push(`\\yshad${cfg.shadowYPx}`);
  overrides.push(`\\i1`);
  overrides.push(`\\b1`);
  const pct = Math.round(finalScale * 100);
  overrides.push(`\\fscx${pct}`, `\\fscy${pct}`);
  return `{${overrides.join('')}}${w.text}`;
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
  const events = sorted.map((seg, i) => {
    const next = sorted[i + 1];
    const clampedEnd = next ? Math.min(seg.end, next.start - EPS) : seg.end;
    const safeEnd = Math.max(clampedEnd, seg.start + EPS);
    const text = seg.words.map((w) => renderWord(w, cfg)).join(' ');
    return `Dialogue: 0,${secondsToAssTime(seg.start)},${secondsToAssTime(safeEnd)},Default,,0,0,0,,${text}`;
  });

  return head + '\n' + events.join('\n') + '\n';
}
