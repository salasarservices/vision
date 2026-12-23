import type { AnimalRecord } from "../types";
import { isUnreadableTag } from "./qc";

export type SortOrder = "upload" | "date" | "tag";

export const SORT_LABELS: Record<SortOrder, string> = {
  upload: "Upload order",
  date: "Date of tagging",
  tag: "Tag number",
};

// Dates on the forms are day-month-year. Anything else sorts last.
function dateValue(text: string): number {
  const match = text.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const [day, month, year] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year < 100 ? 2000 + year : year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.getTime() : Number.MAX_SAFE_INTEGER;
}

function compareTags(left: AnimalRecord, right: AnimalRecord): number {
  const a = left.tag_number.value.replace(/[\s-]/g, "");
  const b = right.tag_number.value.replace(/[\s-]/g, "");
  const unreadable = isUnreadableTag(left.tag_number.value);
  if (unreadable !== isUnreadableTag(right.tag_number.value)) return unreadable ? 1 : -1;
  return a.localeCompare(b, "en", { numeric: true });
}

export function sortRecords(animals: AnimalRecord[], order: SortOrder): AnimalRecord[] {
  if (order === "upload") return animals;
  return [...animals].sort((left, right) => {
    const byDate = order === "date"
      ? dateValue(left.fields.date_of_tagging.value) - dateValue(right.fields.date_of_tagging.value)
      : 0;
    return byDate || compareTags(left, right);
  });
}
