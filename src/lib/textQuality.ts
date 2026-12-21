// Is a PDF page's own text usable? Many Arabic PDFs carry text that only looks right on screen:
// broken font codes ("á^–Ú…") or letters stored one by one with spaces ("ﻓ ﺬ ﻫ ﺐ"). Read aloud or searched,
// such text is nonsense, so those pages are treated like scanned pages and go through text recognition.

export type TextQuality = 'ok' | 'empty' | 'garbled' | 'spaced';

export function textQuality(raw: string): TextQuality {
  const s = raw.normalize('NFKC');
  const solid = s.replace(/\s+/g, '');
  if (solid.length < 12) return 'empty';
  const arabic = (s.match(/[\u0621-\u064a]/g) || []).length;
  const latin = (s.match(/[A-Za-z]/g) || []).length;
  const otherLetters = (s.match(/[\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff]/g) || []).length; // accented Latin, Greek, Cyrillic
  const junk = (s.match(/[\^<>[\]{}|~`@#$%&*_+=\\\u0080-\u00bf\u2018-\u201e\u2020-\u2030\ufffd]/g) || []).length;
  if ((otherLetters + junk) / solid.length > 0.12 && otherLetters + junk > 8) return 'garbled';
  const digits = (s.match(/[0-9\u0660-\u0669\u06f0-\u06f9]/g) || []).length;
  if (arabic + latin + digits < solid.length * 0.45) return 'garbled';
  const tokens = s.split(/\s+/).filter(Boolean);
  const singles = tokens.filter((t) => /^[\u0621-\u064a]$/.test(t)).length;
  if (tokens.length > 12 && singles / tokens.length > 0.35) return 'spaced';
  return 'ok';
}
