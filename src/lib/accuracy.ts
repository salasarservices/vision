// How often the reading matched what the reviewer settled on. Used by the app and the Worker.
import type { AnimalRecord, BatchScore, ExtractedField } from "../types";
import { isMissing, isUnreadableMark } from "./qc";

// Differences that are only layout are not reading errors: spacing, capitals, date punctuation.
function normalise(value: string, isTag: boolean): string {
  const text = value.trim().replace(/\s+/g, " ").toLowerCase();
  if (isTag) return text.replace(/[\s-]/g, "");
  const date = text.match(/^(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{2}|\d{4})$/);
  if (!date) return text;
  const [, day, month, year] = date;
  return `${Number(day)}-${Number(month)}-${year.length === 2 ? `20${year}` : year}`;
}

export function scoreBatch(animals: AnimalRecord[]): BatchScore {
  let correct = 0;
  let scored = 0;
  let unreadable = 0;
  let blank = 0;

  for (const animal of animals) {
    const cells: [ExtractedField, boolean][] = [
      [animal.tag_number, true],
      ...Object.values(animal.fields).map((field): [ExtractedField, boolean] => [field, false]),
    ];
    for (const [field, isTag] of cells) {
      // Nobody can say whether an unreadable value was read correctly.
      if (isUnreadableMark(field.value)) unreadable += 1;
      else if (isMissing(field.value) && isMissing(field.raw_value)) blank += 1;
      else {
        scored += 1;
        if (normalise(field.value, isTag) === normalise(field.raw_value, isTag)) correct += 1;
      }
    }
  }

  const approved = animals.filter((animal) => animal.approved_at).length;
  return {
    correct,
    scored,
    unreadable,
    blank,
    records: animals.length,
    approved,
    complete: animals.length > 0 && approved === animals.length,
    percent: scored ? Math.round((correct / scored) * 1000) / 10 : null,
  };
}
