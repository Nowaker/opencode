export const ADVANCED_GLYPHS = {
  "prompt.priority": "!",
  "prompt.autoSwitch": "↔",
  "prompt.autoReturn": "↶",
  "session.priority": "≡",
  "session.subtaskModel": "⋔",
  "session.spawnModel": "↗",
  "session.nextTurn": "»",
} as const;

export type AdvancedFeature = keyof typeof ADVANCED_GLYPHS;
export type AdvancedTone = "active" | "muted";
export type AdvancedIndicators = Readonly<Partial<Record<AdvancedFeature, AdvancedTone | undefined>>>;
type TurnChoice = "on" | "off" | "inherit";

export interface AdvancedPresentation {
  readonly customized: AdvancedIndicators;
  readonly inheritSwitch?: boolean | undefined;
  readonly inheritReturn?: boolean | undefined;
  readonly switchAllowed?: boolean | undefined;
}

function isAdvancedFeature(key: string): key is AdvancedFeature {
  return Object.hasOwn(ADVANCED_GLYPHS, key);
}

export function advancedGlyph(key: string): string | undefined {
  if (key === "session.autoSwitch") return ADVANCED_GLYPHS["prompt.autoSwitch"];
  if (key === "session.autoReturn") return ADVANCED_GLYPHS["prompt.autoReturn"];
  return isAdvancedFeature(key) ? ADVANCED_GLYPHS[key] : undefined;
}

export function advancedIndicators(input: {
  readonly defaultPriority: string;
  readonly prompt?: { readonly priority?: string | undefined; readonly autoSwitch?: TurnChoice | undefined; readonly autoReturn?: TurnChoice | undefined } | undefined;
  readonly session?: boolean | undefined;
  readonly presentation?: AdvancedPresentation | undefined;
  readonly nextTurn?: boolean | undefined;
}): AdvancedIndicators {
  const { prompt, presentation } = input;
  const turn = (choice: TurnChoice | undefined, inherited: boolean | undefined, allowed = true): AdvancedTone | undefined => {
    if (choice === "off") return "muted";
    if (choice === "on") return allowed ? "active" : "muted";
    if (choice === "inherit" && input.session) return inherited === true ? "active" : "muted";
    return undefined;
  };
  const autoSwitch = turn(prompt?.autoSwitch, presentation?.inheritSwitch, presentation?.switchAllowed);
  const autoReturn = turn(prompt?.autoReturn, presentation?.inheritReturn);
  return {
    ...presentation?.customized,
    ...((prompt?.priority ?? input.defaultPriority) !== "P1" ||
      (prompt?.priority !== undefined && prompt.priority !== input.defaultPriority) ? { "prompt.priority": "active" } : {}),
    ...(autoSwitch === undefined ? {} : { "prompt.autoSwitch": autoSwitch }),
    ...(autoReturn === undefined ? {} : { "prompt.autoReturn": autoReturn }),
    ...(input.nextTurn ? { "session.nextTurn": "active" } : {}),
  };
}

export function advancedControl(indicators: AdvancedIndicators, columns: number, width: (text: string) => number) {
  const plainLabel = columns >= width("Advanced") ? "Advanced" : columns >= width("Adv") ? "Adv" : columns >= width("…") ? "…" : "";
  const labelWithIcons = "Advanced:";
  const icons: { readonly text: string; readonly tone: AdvancedTone }[] = [];
  let room = columns - width(labelWithIcons);
  for (const [key, text] of Object.entries(ADVANCED_GLYPHS)) {
    const tone = isAdvancedFeature(key) ? indicators[key] : undefined;
    if (!tone || width(` ${text}`) > room) continue;
    icons.push({ text, tone });
    room -= width(` ${text}`);
  }
  return { label: icons.length ? labelWithIcons : plainLabel, icons };
}
