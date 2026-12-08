import { describe, expect, it } from "vitest";
import { isSameLanguage } from "@/lib/languages";
import { buildTranslateMessage, cleanTranslation, elapsed } from "@/lib/meeting/prompts";
import { hasSpeech, isShort, joinPieces, slugify } from "@/lib/meeting/text";

describe("text helpers", () => {
  it("joins CJK without spaces and Latin with spaces", () => {
    expect(joinPieces(["えーと", "来週です。"])).toBe("えーと来週です。");
    expect(joinPieces(["我們", "下週見"])).toBe("我們下週見");
    expect(joinPieces(["So", "next week."])).toBe("So next week.");
  });

  it("spots short fragments", () => {
    expect(isShort("um okay")).toBe(true);
    expect(isShort("Let us look at the roadmap")).toBe(false);
    expect(isShort("はい")).toBe(true);
    expect(isShort("来週の会議について話します")).toBe(false);
    expect(isShort("我們下週再討論這個問題")).toBe(false);
  });

  it("ignores punctuation-only text", () => {
    expect(hasSpeech("。")).toBe(false);
    expect(hasSpeech("ok")).toBe(true);
  });

  it("slugs titles", () => {
    expect(slugify("Q3 Roadmap — 東京/台北")).toBe("q3-roadmap-東京-台北");
  });
});

describe("prompts", () => {
  it("cleans wrappers around a translation", () => {
    expect(cleanTranslation('"Hello there."')).toBe("Hello there.");
    expect(cleanTranslation("Translation: Hello")).toBe("Hello");
    expect(cleanTranslation("「こんにちは」")).toBe("こんにちは");
    expect(cleanTranslation("  plain  ")).toBe("plain");
  });

  it("builds a translation message", () => {
    const message = buildTranslateMessage({ channel: "others", lang: "zh-CN", text: "我们下周发布" }, "ja", []);
    expect(message).toBe("Target language: Japanese\n\nTranslate: (Others, spoken in Mandarin Chinese (Simplified script))\n我们下周发布");
  });

  it("formats elapsed time", () => {
    expect(elapsed(3_723_000, 0)).toBe("01:02:03");
  });

  it("knows when no translation is needed", () => {
    expect(isSameLanguage("zh-TW", "zh-Hant")).toBe(true);
    expect(isSameLanguage("zh-CN", "zh-Hant")).toBe(false);
    expect(isSameLanguage("en-US", "ja")).toBe(false);
  });
});
