/** Small text helpers for speech-to-text output in English, Japanese and Chinese. */

const CJK = /[぀-ヿ㐀-鿿＀-￯]/u;
const CJK_ALL = /[぀-ヿ㐀-鿿]/gu;

/** Joins pieces: CJK text without a space, others with one. */
export function joinPieces(pieces: string[]): string {
  let out = "";
  for (const raw of pieces) {
    const piece = raw.trim();
    if (!piece) {
      continue;
    }
    if (!out) {
      out = piece;
    } else if (CJK.test(out.at(-1) ?? "") || CJK.test(piece[0])) {
      out += piece;
    } else {
      out += ` ${piece}`;
    }
  }
  return out;
}

/** True when the text has any letters or digits (not just punctuation). */
export function hasSpeech(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/** A short fragment (fewer than 4 words, or 8 CJK characters) is worth waiting for more. */
export function isShort(text: string): boolean {
  const t = text.trim();
  const cjk = (t.match(CJK_ALL) ?? []).length;
  if (cjk > 0) {
    return cjk < 8;
  }
  return t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length < 4;
}

/** True when the text ends a sentence (. ? ! 。？！). */
export function endsSentence(text: string): boolean {
  return /[.?!。？！]\s*$/u.test(text);
}

/** A file-name-safe slug, keeping CJK characters. */
export function slugify(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}
