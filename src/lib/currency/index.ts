import type { WordToken } from '../deepgram/transcribe';

export interface NumberRewrite {
  indices: number[];     // contiguous word indices being collapsed
  to: string;            // formatted token like "$1.7M" or "30%"
}

/**
 * Detect currency / percent runs in a Deepgram word list and collapse them to short tokens.
 * Pure regex / number parsing — no LLM.
 *
 * Patterns supported:
 *   "30 percent"               -> "30%"
 *   "thirty percent"           -> "30%"
 *   "1,700,000" or "1700000"   -> "$1.7M"
 *   "350 k"                    -> "$350K"
 *   "2.1"  (with prior context "million") -> "$2.1M"
 *   "$3,000,000"               -> "$3M"
 */
export function detectNumberRewrites(words: WordToken[]): NumberRewrite[] {
  const out: NumberRewrite[] = [];
  const used = new Set<number>();

  for (let i = 0; i < words.length; i++) {
    if (used.has(i)) continue;
    const w = words[i];

    // CURRENCY with explicit $ prefix on the same token (Deepgram occasionally produces "$3,000,000")
    const dollarMatch = w.punctuated.match(/^\$([\d,]+(?:\.\d+)?)$/);
    if (dollarMatch) {
      const num = parseFloat(dollarMatch[1].replace(/,/g, ''));
      if (!isNaN(num)) {
        out.push({ indices: [i], to: formatCurrency(num) });
        used.add(i);
        continue;
      }
    }

    // CURRENCY as numeric word optionally followed by "thousand"/"k"/"million"/"M"/"billion"/"B"
    const numMatch = parseNumeric(w.punctuated);
    if (numMatch != null) {
      let value = numMatch.value;
      const consumed = [i];
      let j = i + 1;
      // optional magnitude word
      const mag = j < words.length ? magnitudeFactor(words[j].punctuated) : null;
      if (mag != null) {
        value *= mag.factor;
        consumed.push(j);
        j++;
      }
      // optional "dollars" / "dollar" — consume but doesn't change value
      if (j < words.length && /^dollars?[.,]?$/i.test(words[j].punctuated)) {
        consumed.push(j);
        j++;
      }
      // optional "percent" -> emit as percent instead of currency
      if (j < words.length && /^percent[.,]?$/i.test(words[j].punctuated)) {
        consumed.push(j);
        const to = `${formatNumber(value)}%`;
        for (const idx of consumed) used.add(idx);
        out.push({ indices: consumed, to });
        continue;
      }

      // emit as currency only if context suggests money
      if (mag != null || isCurrencyContext(words, i)) {
        const to = formatCurrency(value);
        for (const idx of consumed) used.add(idx);
        out.push({ indices: consumed, to });
        continue;
      }
    }

    // Word-form number ("thirty", "one point five", etc.) followed by "percent"
    const wordNum = parseWordNumber(words, i);
    if (wordNum) {
      const after = wordNum.endIndex + 1;
      // currency: word-number + magnitude
      let value = wordNum.value;
      let consumed = [...wordNum.indices];
      const mag2 = after < words.length ? magnitudeFactor(words[after].punctuated) : null;
      if (mag2 != null) {
        value *= mag2.factor;
        consumed.push(after);
      }
      const next = after + (mag2 ? 1 : 0);
      // "dollars"
      if (next < words.length && /^dollars?[.,]?$/i.test(words[next].punctuated)) {
        consumed.push(next);
        for (const idx of consumed) used.add(idx);
        out.push({ indices: consumed, to: formatCurrency(value) });
        continue;
      }
      // "percent"
      if (next < words.length && /^percent[.,]?$/i.test(words[next].punctuated)) {
        consumed.push(next);
        for (const idx of consumed) used.add(idx);
        out.push({ indices: consumed, to: `${formatNumber(value)}%` });
        continue;
      }
    }
  }

  return out;
}

function parseNumeric(text: string): { value: number } | null {
  const clean = text.replace(/[,$]/g, '').replace(/[.,!?]$/, '');
  if (!/^-?\d+(\.\d+)?$/.test(clean)) return null;
  const v = parseFloat(clean);
  return isNaN(v) ? null : { value: v };
}

function magnitudeFactor(text: string): { factor: number } | null {
  const t = text.toLowerCase().replace(/[.,!?]$/, '');
  if (t === 'thousand' || t === 'k') return { factor: 1_000 };
  if (t === 'million' || t === 'm') return { factor: 1_000_000 };
  if (t === 'billion' || t === 'b') return { factor: 1_000_000_000 };
  return null;
}

function isCurrencyContext(words: WordToken[], i: number): boolean {
  // Look at +/- 3 words for currency context cues.
  for (let k = Math.max(0, i - 3); k <= Math.min(words.length - 1, i + 3); k++) {
    const t = words[k].punctuated.toLowerCase();
    if (/dollars?|revenue|profit|margin|cash|sold|bought|paid|cost|price|valuation|raise|raised/.test(t)) return true;
  }
  return false;
}

const WORD_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function parseWordNumber(words: WordToken[], i: number): { value: number; indices: number[]; endIndex: number } | null {
  const indices: number[] = [];
  let value = 0;
  let lastWasFractional = false;
  let fractional = 0;
  let fractionalDigits = 0;

  for (let k = i; k < Math.min(words.length, i + 6); k++) {
    const t = words[k].punctuated.toLowerCase().replace(/[.,!?]$/, '');
    if (t === 'point') {
      if (indices.length === 0) return null;
      lastWasFractional = true;
      indices.push(k);
      continue;
    }
    if (lastWasFractional) {
      if (WORD_NUMBERS[t] != null && WORD_NUMBERS[t] < 10) {
        fractional = fractional * 10 + WORD_NUMBERS[t];
        fractionalDigits++;
        indices.push(k);
        continue;
      }
      break;
    }
    if (WORD_NUMBERS[t] != null) {
      value += WORD_NUMBERS[t];
      indices.push(k);
      continue;
    }
    if (t === 'hundred') {
      value *= 100;
      indices.push(k);
      continue;
    }
    break;
  }

  if (indices.length === 0) return null;
  if (lastWasFractional && fractionalDigits > 0) {
    value += fractional / Math.pow(10, fractionalDigits);
  }
  return { value, indices, endIndex: indices[indices.length - 1] };
}

function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 10) / 10);
}

function formatCurrency(n: number): string {
  if (n >= 1_000_000_000) return `$${formatNumber(n / 1_000_000_000)}B`;
  if (n >= 1_000_000) return `$${formatNumber(n / 1_000_000)}M`;
  if (n >= 1_000) return `$${formatNumber(n / 1_000)}K`;
  return `$${formatNumber(n)}`;
}
