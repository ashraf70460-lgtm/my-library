// Speech preparation: turns book text into text a voice reads well, just before it is spoken.
// The book itself is never changed. Used by the free device voice, the reader's read-aloud and the AI voice.
//
//  1. Your pronunciation list (all books + this book): a word → how to say it (phonetic spelling, or with diacritics).
//  2. Abbreviations: د. → الدكتور, ص 12 → صفحة ١٢, 1990م → ميلادية, ﷺ → صلى الله عليه وسلم, Dr. → Doctor, e.g. → for example …
//  3. Numbers in Arabic text as words: 1998 → ألف وتسعمئة وثمانية وتسعون, 3.5 → ثلاثة فاصلة خمسة, 25% → خمسة وعشرون بالمئة,
//     ranges 10-20 → عشرة إلى عشرين, times 10:30, money $5, long codes and phone numbers digit by digit.
//  4. Symbols: % & + = × ÷ ° ~ → ½ ¼ ¾ said as words; decorative marks (* • # | _) and citation marks [12] dropped; links shortened.
//  5. Optional: capital-letter abbreviations spelled letter by letter (COPD → C O P D).
import { useStore } from '../store';

export interface PronEntry { from: string; to: string }
export interface SpeechPrefs { numbers: boolean; symbols: boolean; abbreviations: boolean; spellCaps: boolean; dict: PronEntry[] }
export const DEFAULT_SPEECH: SpeechPrefs = { numbers: true, symbols: true, abbreviations: true, spellCaps: false, dict: [] };
export const SPEECH_VERSION = 1; // bump when the rules change (new AI audio is made with the new rules)

export const speechPrefs = (): SpeechPrefs => ({ ...DEFAULT_SPEECH, ...((useStore.getState().settings as any).speech || {}) });

// ---------------- numbers ----------------
const AR_ONES = ['صفر', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة',
  'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const AR_TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const AR_HUNDREDS = ['', 'مئة', 'مئتان', 'ثلاثمئة', 'أربعمئة', 'خمسمئة', 'ستمئة', 'سبعمئة', 'ثمانمئة', 'تسعمئة'];
const AR_SCALES: [number, string, string, string][] = [ // value, one, two, plural (3–10)
  [1e9, 'مليار', 'ملياران', 'مليارات'], [1e6, 'مليون', 'مليونان', 'ملايين'], [1e3, 'ألف', 'ألفان', 'آلاف'],
];
function arBelow1000(n: number): string {
  const h = Math.floor(n / 100), r = n % 100, parts: string[] = [];
  if (h) parts.push(AR_HUNDREDS[h]);
  if (r) parts.push(r < 20 ? AR_ONES[r] : r % 10 ? `${AR_ONES[r % 10]} و${AR_TENS[Math.floor(r / 10)]}` : AR_TENS[r / 10]);
  return parts.join(' و');
}
export function arabicNumber(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n >= 1e12) return String(n);
  if (n === 0) return AR_ONES[0];
  const parts: string[] = [];
  let rest = Math.floor(n);
  for (const [v, one, two, many] of AR_SCALES) {
    const q = Math.floor(rest / v); rest %= v;
    if (!q) continue;
    parts.push(q === 1 ? one : q === 2 ? two : q <= 10 ? `${arBelow1000(q)} ${many}` : `${arBelow1000(q)} ${one}`);
  }
  if (rest) parts.push(arBelow1000(rest));
  return parts.join(' و');
}
const EN_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function enBelow1000(n: number): string {
  const h = Math.floor(n / 100), r = n % 100, p: string[] = [];
  if (h) p.push(`${EN_ONES[h]} hundred`);
  if (r) p.push(r < 20 ? EN_ONES[r] : EN_TENS[Math.floor(r / 10)] + (r % 10 ? `-${EN_ONES[r % 10]}` : ''));
  return p.join(' and ');
}
export function englishNumber(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n >= 1e12) return String(n);
  if (n === 0) return 'zero';
  const p: string[] = []; let rest = Math.floor(n);
  for (const [v, w] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']] as [number, string][]) {
    const q = Math.floor(rest / v); rest %= v; if (q) p.push(`${enBelow1000(q)} ${w}`);
  }
  if (rest) p.push(enBelow1000(rest));
  return p.join(' ');
}

const toLatinDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
const digitWords = (s: string, ar: boolean) => s.split('').map((d) => (ar ? AR_ONES : EN_ONES)[+d]).join(ar ? ' ' : ' ');
/** One number as words (Arabic text only; English voices already read digits well). */
function sayNumber(raw: string, ar: boolean): string {
  let s = toLatinDigits(raw).replace(/[٬,](?=\d{3}(\D|$))/g, '').replace('٫', '.');
  if (!ar) return s;
  if (/^0\d/.test(s) || s.replace('.', '').length > 12) return digitWords(s.replace('.', ''), true); // codes, phone numbers
  const [i, f] = s.split('.');
  const whole = arabicNumber(Number(i));
  if (!f) return whole;
  return `${whole} فاصلة ${/^0/.test(f) ? digitWords(f, true) : arabicNumber(Number(f))}`;
}

// ---------------- abbreviations ----------------
const AR_ABBR: [RegExp, string][] = [
  [/ﷺ/g, ' صلى الله عليه وسلم '], [/ﷻ/g, ' جل جلاله '], [/ﷲ/g, 'الله'], [/﷽/g, 'بسم الله الرحمن الرحيم'],
  [/\(\s*ص\s*\)/g, ' صلى الله عليه وسلم '], [/\(\s*رض\s*\)/g, ' رضي الله عنه '], [/\(\s*ع\s*\)/g, ' عليه السلام '], [/\(\s*رح\s*\)/g, ' رحمه الله '],
  [/أ\s?\.\s?د\s?\.\s?/g, 'الأستاذ الدكتور '], [/(^|[\s(«"])د\s?\.\s?(?=[\u0621-\u064A])/g, '$1الدكتور '],
  [/ق\s?\.\s?م\.?/g, 'قبل الميلاد'], [/(^|[\s(])إلخ\.?/g, '$1إلى آخره'], [/(^|[\s(])اهـ\.?(?=[\s.)]|$)/g, '$1انتهى'],
  [/(\d)\s?هـ(?![\u0621-\u064A])/g, '$1 هجرية'], [/(\d{3,4})\s?م(?![\u0621-\u064A])/g, '$1 ميلادية'],
  [/(^|[\s(،,])ص\s?\.?\s?(?=[\d٠-٩])/g, '$1صفحة '], [/(^|[\s(،,])ج\s?\.?\s?(?=[\d٠-٩])/g, '$1الجزء '],
  [/(^|[\s(،,])ط\s?\.?\s?(?=[\d٠-٩])/g, '$1الطبعة '],
];
const EN_ABBR: [RegExp, string][] = [
  [/\bDr\./g, 'Doctor'], [/\bMr\./g, 'Mister'], [/\bMrs\./g, 'Missus'], [/\bMs\./g, 'Miz'], [/\bProf\./g, 'Professor'],
  [/\be\.g\./gi, 'for example'], [/\bi\.e\./gi, 'that is'], [/\betc\./gi, 'et cetera'], [/\bvs\.?(?=\s)/gi, 'versus'],
  [/\bapprox\./gi, 'approximately'], [/\bNo\.\s?(?=\d)/g, 'number '], [/\bpp\.\s?(?=\d)/g, 'pages '], [/\bp\.\s?(?=\d)/g, 'page '],
  [/\bFig\.\s?(?=\d)/g, 'Figure '], [/\b[Cc]h\.\s?(?=\d)/g, 'chapter '], [/\b[Vv]ol\.\s?(?=\d)/g, 'volume '],
  [/\b(Chapter|Part|Book|Volume|Act|Section|Appendix)\s+([IVXLC]{1,7})\b/g, (_m: string, w: string, r: string) => `${w} ${roman(r) || r}`] as any,
];
function roman(s: string): number {
  const v: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
  let n = 0;
  for (let i = 0; i < s.length; i++) { const a = v[s[i]], b = v[s[i + 1]] || 0; if (!a) return 0; n += a < b ? -a : a; }
  return n;
}

// ---------------- the whole preparation ----------------
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasArabic = (s: string) => /[\u0621-\u064A]/.test(s);
const PREFIX = '(و|ف|ب|ل|ك|ال|وال|فال|بال|كال|لل|ولل)?';
const NUM = '[\\d٠-٩]+(?:[٬,][\\d٠-٩]{3})*(?:[.٫][\\d٠-٩]+)?';

/** Apply the pronunciation list: whole words only; Arabic words also with و/ف/ب/ل/ك/ال in front. */
export function applyDict(text: string, dict: PronEntry[]): string {
  let out = text;
  for (const e of [...dict].sort((a, b) => b.from.length - a.from.length)) {
    const from = e.from.trim(); if (!from || !e.to.trim()) continue;
    const ar = hasArabic(from);
    const re = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${ar ? PREFIX : '()'}${escapeRe(from)}(?![\\p{L}\\p{M}\\p{N}])`, ar ? 'gu' : 'giu');
    out = out.replace(re, (_m, pre) => `${pre || ''}${e.to.trim()}`);
  }
  return out;
}

export function speechText(input: string, lang: string, bookDict: PronEntry[] = [], prefs: SpeechPrefs = speechPrefs()): string {
  const ar = lang.startsWith('ar') || (lang !== 'en' && hasArabic(input));
  let s = input;
  // your words first, so they win over every rule below
  s = applyDict(s, [...(prefs.dict || []), ...bookDict]);
  if (prefs.abbreviations) for (const [re, to] of ar ? [...AR_ABBR, ...EN_ABBR] : EN_ABBR) s = s.replace(re, to as any);
  if (prefs.symbols) {
    s = s
      .replace(/~\s?(?=[\d٠-٩])/g, ar ? 'تقريباً ' : 'about ')
      .replace(/https?:\/\/\S+|www\.\S+/gi, ar ? ' (رابط) ' : ' (link) ')
      .replace(/\[\s*[\d٠-٩,،\s-]+\s*\]/g, '')                     // citation marks [12]
      .replace(/[*•●▪■◆♦✦✧★☆|_~^`#]+(?=\s|$)|(?<=\s|^)[*•●▪■◆♦✦✧★☆|_^`#]+/g, ' ')
      .replace(/½/g, ar ? ' ونصف ' : ' and a half ').replace(/¼/g, ar ? ' وربع ' : ' and a quarter ').replace(/¾/g, ar ? ' وثلاثة أرباع ' : ' and three quarters ')
      .replace(new RegExp(`(${NUM})\\s?[-–—]\\s?(${NUM})`, 'g'), ar ? '$1 إلى $2' : '$1 to $2') // ranges
      .replace(new RegExp(`[$]\\s?(${NUM})`, 'g'), ar ? '$1 دولار' : '$1 dollars')
      .replace(new RegExp(`€\\s?(${NUM})`, 'g'), ar ? '$1 يورو' : '$1 euros').replace(new RegExp(`£\\s?(${NUM})`, 'g'), ar ? '$1 جنيه إسترليني' : '$1 pounds')
      .replace(/°\s?[CС]/g, ar ? ' درجة مئوية' : ' degrees Celsius').replace(/°\s?F/g, ar ? ' درجة فهرنهايت' : ' degrees Fahrenheit').replace(/°/g, ar ? ' درجة' : ' degrees')
      .replace(new RegExp(`(${NUM})\\s?[%٪]`, 'g'), ar ? '$1 بالمئة' : '$1 percent').replace(/[%٪]/g, ar ? ' بالمئة' : ' percent')
      .replace(/\s&\s/g, ar ? ' و' : ' and ').replace(/\s\+\s|(?<=[\d٠-٩])\+(?=[\d٠-٩])/g, ar ? ' زائد ' : ' plus ')
      .replace(/\s=\s|(?<=[\d٠-٩])=(?=[\d٠-٩])/g, ar ? ' يساوي ' : ' equals ').replace(/\s?[×]\s?/g, ar ? ' ضرب ' : ' times ').replace(/\s?÷\s?/g, ar ? ' على ' : ' divided by ')
      .replace(/\s?[→⟶⇒]\s?/g, ar ? ' إلى ' : ' to ')
      .replace(/\s[–—]\s|\s?—\s?/g, ar ? '، ' : ', ').replace(/\.{4,}|…{2,}/g, '… ')
      .replace(new RegExp(`(${NUM})\\s?/\\s?(${NUM})\\s?/\\s?(${NUM})`, 'g'), '$1، $2، $3');          // dates 12/5/2020
  }
  if (prefs.numbers && ar) s = s.replace(new RegExp(`(?<![A-Za-z\\d٠-٩])${NUM}(?![A-Za-z\\d٠-٩])`, 'g'), (n) => sayNumber(n, true));
  if (prefs.spellCaps) s = s.replace(/\b([A-Z]{2,6})\b/g, (m) => m.split('').join(' '));
  return s.replace(/[ \t]{2,}/g, ' ').trim();
}
