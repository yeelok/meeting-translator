/** Languages the POC supports: what people speak (speech recognition) and what to translate into. */

export const SPOKEN_LANGUAGES = ["en-US", "ja-JP", "zh-CN", "zh-TW"] as const;
export type SpokenLanguage = (typeof SPOKEN_LANGUAGES)[number];

export const TARGET_LANGUAGES = ["en", "ja", "zh-Hant"] as const;
export type TargetLanguage = (typeof TARGET_LANGUAGES)[number];

export const SPOKEN_LABELS: Record<SpokenLanguage, string> = {
  "en-US": "English",
  "ja-JP": "日本語 Japanese",
  "zh-CN": "普通话 Mandarin (mainland)",
  "zh-TW": "國語 Mandarin (Taiwan)",
};

export const TARGET_LABELS: Record<TargetLanguage, string> = {
  en: "English",
  ja: "日本語 Japanese",
  "zh-Hant": "繁體中文 Chinese (Traditional)",
};

/** Short tag shown next to each line. */
export const SPOKEN_TAGS: Record<SpokenLanguage, string> = { "en-US": "EN", "ja-JP": "JA", "zh-CN": "ZH", "zh-TW": "ZH" };
export const TARGET_TAGS: Record<TargetLanguage, string> = { en: "EN", ja: "JA", "zh-Hant": "繁中" };

/** The language's name as written for Claude. */
export function spokenName(language: SpokenLanguage): string {
  return { "en-US": "English", "ja-JP": "Japanese", "zh-CN": "Mandarin Chinese (Simplified script)", "zh-TW": "Mandarin Chinese (Traditional script)" }[language];
}

export function targetName(language: TargetLanguage): string {
  return { en: "English", ja: "Japanese", "zh-Hant": "Traditional Chinese (繁體中文, Taiwan usage)" }[language];
}

/** True when lines spoken in this language need no translation into the target. */
export function isSameLanguage(spoken: SpokenLanguage, target: TargetLanguage): boolean {
  return (spoken === "en-US" && target === "en") || (spoken === "ja-JP" && target === "ja") || (spoken === "zh-TW" && target === "zh-Hant");
}

export function isSpokenLanguage(value: unknown): value is SpokenLanguage {
  return typeof value === "string" && (SPOKEN_LANGUAGES as readonly string[]).includes(value);
}

export function isTargetLanguage(value: unknown): value is TargetLanguage {
  return typeof value === "string" && (TARGET_LANGUAGES as readonly string[]).includes(value);
}
