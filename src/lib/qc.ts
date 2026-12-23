import type { AnimalRecord, ExtractedField, FieldKey, ReviewFlag } from "../types";

// One label for anything the page does not give, whatever the model calls it.
export const NOT_WRITTEN = "Not written";

const MISSING_MARKERS = new Set([
  "", "NOT WRITTEN", "[NOT WRITTEN]", "[NOT RECORDED]", "[TO CONFIRM]", "[NOT ON FORM]", "[NO DATE]",
]);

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
  return isMissing(tag) || tag.includes("?");
}

// Tags on these forms are 12 digits. Spaces and hyphens are ignored.
export function isStandardTag(value: string): boolean {
  return /^\d{12}$/.test(value.replace(/[\s-]/g, ""));
}

export function editField(field: ExtractedField, value: string): ExtractedField {
  const missing = isMissing(value);
  // raw_value keeps what Claude read, so the export shows both readings.
  return {
    ...field,
    value: missing && !value.trim() ? NOT_WRITTEN : value,
    needs_review: true,
    flags: missing ? ["missing"] : [],
    note: "Edited by reviewer. Confirm the new value.",
    confirmed_at: undefined,
  };
}

export function confirmValue(field: ExtractedField): ExtractedField {
  return { ...field, needs_review: false, confirmed_at: new Date().toISOString() };
}

export function deriveQcStatus(animal: AnimalRecord): AnimalRecord["qc_status"] {
  if (tagNeedsCheck(animal)) return "Hold";
  const openField = Object.entries(animal.fields).some(
    ([key, field]) => fieldNeedsReview(field, key as FieldKey),
  );
  return animal.discrepancies.length > 0 || animal.queries?.length || openField ? "Query" : "Clear";
}

export function tagNeedsCheck(animal: AnimalRecord): boolean {
  const tag = animal.tag_number;
  if (isUnreadableTag(tag.value)) return true;
  if (tag.confirmed_at) return false;
  return animal.tag_number_confidence < 0.7 || !isStandardTag(tag.value) || fieldNeedsReview(tag);
}

// Flagged fields still waiting, and those a reviewer has already confirmed.
export function reviewProgress(animal: AnimalRecord): { open: number; done: number } {
  const entries = Object.entries(animal.fields) as [FieldKey, ExtractedField][];
  const open = entries.filter(([key, field]) => fieldNeedsReview(field, key)).length + (tagNeedsCheck(animal) ? 1 : 0);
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
