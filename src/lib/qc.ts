import type { AnimalRecord, ExtractedField, FieldKey, ReviewFlag } from "../types";

// One label for anything the page does not give, whatever the model calls it.
export const NOT_WRITTEN = "Not written";

const MISSING_MARKERS = new Set([
  "", "NOT WRITTEN", "[NOT WRITTEN]", "[NOT RECORDED]", "[TO CONFIRM]", "[NOT ON FORM]", "[NO DATE]",
]);

// The reviewer's mark for a value nobody can make out on the page.
export const UNREADABLE = "Unreadable";

export function isUnreadableMark(value: string): boolean {
  return /^\[?unreadable( tag)?\]?$/i.test(value.trim());
}

export function isMissing(value: string): boolean {
  return MISSING_MARKERS.has(value.trim().toUpperCase());
}

export function confidencePercent(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 100);
}

export function makeField(
  value: unknown,
  confidence = 0,
  sourceFiles: string[] = [],
  note = "",
): ExtractedField {
  const text = value == null ? "" : String(value).trim();
  const missing = isMissing(text);
  const raw = missing ? NOT_WRITTEN : text;

  return {
    value: raw,
    raw_value: raw,
    confidence: Number.isFinite(confidence) ? confidence : 0,
    needs_review: missing || confidence < 0.7,
    flags: missing ? ["missing"] : [],
    note: note || (missing ? "Not written on the page. Type a value, or confirm to leave it." : ""),
    source_files: sourceFiles,
  };
}

function isExtractedField(value: unknown): value is ExtractedField {
  return typeof value === "object" && value !== null && "value" in value && "confidence" in value && "flags" in value;
}

export function fieldNeedsReview(field: ExtractedField, key?: FieldKey): boolean {
  if (field.confirmed_at) return false;
  // No form in use has an origin line, so a blank origin alone does not hold a record.
  if (key === "origin_of_breed" && field.flags.includes("missing")) return false;
  return field.needs_review || field.confidence < 0.7;
}

export function isUnreadableTag(value: string): boolean {
  const tag = value.trim();
  return isMissing(tag) || tag.includes("?") || isUnreadableMark(tag);
}

// Tags on these forms are 12 digits. Spaces and hyphens are ignored.
export function isStandardTag(value: string): boolean {
  return /^\d{12}$/.test(value.replace(/[\s-]/g, ""));
}

export const TAG_WARNING = "The last digit of the tag does not match the other 11, so a digit may be misread.";

// The 12th digit behaves as a check digit: weigh the first 11 by 11 down to 1, add them up and
// take the remainder after dividing by 9. Worked out from checked tags (73 of 74 agree), not from
// an official specification, so a mismatch only asks the reviewer to look again.
export function tagCheckFails(value: string): boolean {
  if (!isStandardTag(value)) return false;
  const tag = value.replace(/[\s-]/g, "");
  const sum = [...tag.slice(0, 11)].reduce((total, digit, index) => total + Number(digit) * (11 - index), 0);
  return sum % 9 !== Number(tag[11]);
}

export function editField(field: ExtractedField, value: string): ExtractedField {
  const missing = isMissing(value);
  const unreadable = isUnreadableMark(value);
  // raw_value keeps what Claude read, so the export shows both readings.
  return {
    ...field,
    value: missing && !value.trim() ? NOT_WRITTEN : value,
    needs_review: true,
    flags: missing ? ["missing"] : unreadable ? ["unreadable"] : [],
    note: "Edited by reviewer. Confirm the new value.",
    confirmed_at: undefined,
  };
}

export function confirmValue(field: ExtractedField): ExtractedField {
  return { ...field, needs_review: false, confirmed_at: new Date().toISOString() };
}

// Marking is itself the reviewer's decision, so there is nothing left to confirm.
export function markUnreadable(field: ExtractedField): ExtractedField {
  return confirmValue({ ...field, value: UNREADABLE, flags: ["unreadable"], note: "Marked unreadable by the reviewer." });
}

export function deriveQcStatus(animal: AnimalRecord): AnimalRecord["qc_status"] {
  // An animal without a readable tag stays on Hold, even once the reviewer has accepted that.
  if (isUnreadableTag(animal.tag_number.value) || tagNeedsCheck(animal)) return "Hold";
  const openField = Object.entries(animal.fields).some(
    ([key, field]) => field.flags.includes("unreadable") || fieldNeedsReview(field, key as FieldKey),
  );
  return animal.discrepancies.length > 0 || animal.queries?.length || openField || tagWarningOpen(animal) ? "Query" : "Clear";
}

// Stays open until the reviewer confirms the tag. A warning, so on its own it never causes a Hold.
export function tagWarningOpen(animal: AnimalRecord): boolean {
  return !animal.tag_number.confirmed_at && tagCheckFails(animal.tag_number.value);
}

export function tagIsFlagged(animal: AnimalRecord): boolean {
  return tagNeedsCheck(animal) || tagWarningOpen(animal);
}

export function tagNeedsCheck(animal: AnimalRecord): boolean {
  const tag = animal.tag_number;
  if (isUnreadableMark(tag.value) && tag.confirmed_at) return false;
  if (isUnreadableTag(tag.value)) return true;
  if (tag.confirmed_at) return false;
  return animal.tag_number_confidence < 0.7 || !isStandardTag(tag.value) || fieldNeedsReview(tag);
}

// Flagged fields still waiting, and those a reviewer has already confirmed.
export function reviewProgress(animal: AnimalRecord): { open: number; done: number } {
  const entries = Object.entries(animal.fields) as [FieldKey, ExtractedField][];
  const open = entries.filter(([key, field]) => fieldNeedsReview(field, key)).length + (tagIsFlagged(animal) ? 1 : 0);
  const done = entries.filter(([, field]) => field.confirmed_at).length + (animal.tag_number.confirmed_at ? 1 : 0);
  return { open, done };
}

// Any change to a record withdraws its approval.
export function reviseRecord(animal: AnimalRecord, change: Partial<AnimalRecord>): AnimalRecord {
  const next = { ...animal, ...change, approved_at: undefined };
  return { ...next, qc_status: deriveQcStatus(next) };
}

export function normalizeAnimal(input: Partial<AnimalRecord>, index: number, sourceFiles: string[] = []): AnimalRecord {
  const tagInput = input.tag_number ?? {};
  const fields = {} as Record<FieldKey, ExtractedField>;
  for (const definition of [
    { key: "name_of_breed" },
    { key: "milk_yield_liters_per_day" },
    { key: "number_of_lactations" },
    { key: "type_of_breed" },
    { key: "date_of_tagging" },
    { key: "name_of_veterinary_surgeon" },
    { key: "origin_of_breed" },
    { key: "vaccination_date" },
  ] as { key: FieldKey }[]) {
    const candidate = input.fields?.[definition.key];
    const field: ExtractedField = isExtractedField(candidate)
      ? { ...candidate, source_files: candidate.source_files?.length ? candidate.source_files : sourceFiles }
      : makeField(candidate ?? "", 0, sourceFiles);
    field.needs_review = fieldNeedsReview(field, definition.key);
    fields[definition.key] = field;
  }

  const tag: ExtractedField = isExtractedField(tagInput)
    ? { ...tagInput, source_files: tagInput.source_files?.length ? tagInput.source_files : sourceFiles }
    : makeField(tagInput, input.tag_number_confidence ?? 0, sourceFiles);
  tag.needs_review = fieldNeedsReview(tag);

  const animal: AnimalRecord = {
    id: input.id || `animal-${index + 1}`,
    tag_number: tag,
    fields,
    tag_number_confidence: input.tag_number_confidence ?? tag.confidence,
    overall_confidence: input.overall_confidence ?? Math.min(tag.confidence, ...Object.values(fields).map((field) => field.confidence)),
    qc_status: input.qc_status || "Query",
    discrepancies: input.discrepancies || [],
    source_files: input.source_files?.length ? input.source_files : sourceFiles,
  };
  animal.qc_status = deriveQcStatus(animal);
  return animal;
}
