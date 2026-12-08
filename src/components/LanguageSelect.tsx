"use client";

import { SPOKEN_LABELS, SPOKEN_LANGUAGES, TARGET_LABELS, TARGET_LANGUAGES, type SpokenLanguage, type TargetLanguage } from "@/lib/languages";

export function SpokenSelect(props: { label: string; value: SpokenLanguage; onChange: (value: SpokenLanguage) => void; disabled?: boolean }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <select value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value as SpokenLanguage)}>
        {SPOKEN_LANGUAGES.map((code) => (
          <option key={code} value={code}>
            {SPOKEN_LABELS[code]}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TargetSelect(props: { label: string; value: TargetLanguage; onChange: (value: TargetLanguage) => void; disabled?: boolean }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <select value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value as TargetLanguage)}>
        {TARGET_LANGUAGES.map((code) => (
          <option key={code} value={code}>
            {TARGET_LABELS[code]}
          </option>
        ))}
      </select>
    </label>
  );
}
