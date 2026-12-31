/**
 * `qst_…#2`: one question of a request that asks several, counted from 1 in
 * the order they were asked, so that it stays the same question when another
 * one is answered. The id alone means the request. Browser-safe.
 */
export interface QuestionRef {
  readonly id: string;
  readonly number?: number;
}

/** The number, right behind an id, as the source of a regular expression. */
export const QUESTION_NUMBER = String.raw`#(?<number>[1-9]\d{0,2})(?![0-9A-Za-z_])`;
const BEHIND_ID = new RegExp(QUESTION_NUMBER, "y");
const WHOLE = new RegExp(`^(?<id>qst_[0-9A-Za-z]+)(?:${QUESTION_NUMBER})?$`);

/** The number written right behind the id that ends at `end`. */
export function questionNumberAt(text: string, end: number): number | undefined {
  BEHIND_ID.lastIndex = end;
  const number = BEHIND_ID.exec(text)?.groups?.["number"];
  return number === undefined ? undefined : Number(number);
}

/** What a text names that is an id, with its number or without, and nothing else. */
export function parseQuestionRef(text: string): QuestionRef | null {
  const groups = WHOLE.exec(text)?.groups;
  if (groups?.["id"] === undefined) return null;
  return groups["number"] === undefined ? { id: groups["id"] } : { id: groups["id"], number: Number(groups["number"]) };
}

export function questionRefText(id: string, number: number | undefined): string {
  return number === undefined ? id : `${id}#${number}`;
}
