// Degrees clockwise.
export type Turn = 0 | 90 | 180 | 270;

export const FIELD_DEFINITIONS = [
  { key: "name_of_breed", label: "Name of breed" },
  { key: "milk_yield_liters_per_day", label: "Milk Yield (Liters/day)" },
  { key: "number_of_lactations", label: "Number of Lactations" },
  { key: "type_of_breed", label: "Type of Breed" },
  { key: "date_of_tagging", label: "Date of Tagging" },
  { key: "name_of_veterinary_surgeon", label: "Name of Veterinary Surgeon" },
  { key: "origin_of_breed", label: "Origin of breed" },
  { key: "vaccination_date", label: "Vaccination date" },
] as const;

export type FieldKey = (typeof FIELD_DEFINITIONS)[number]["key"];
export type QcStatus = "Clear" | "Query" | "Hold";
export type ReviewFlag =
  | "ambiguous"
  | "missing"
  | "not_on_form"
  | "not_recorded"
  | "needs_confirmation"
  | "validation"
  | "unreadable";

export type ExtractedField = {
  value: string;
  raw_value: string;
  confidence: number;
  needs_review: boolean;
  flags: ReviewFlag[];
  note: string;
  source_files: string[];
  confirmed_at?: string;
};

export type AnimalRecord = {
  id: string;
  tag_number: ExtractedField;
  fields: Record<FieldKey, ExtractedField>;
  tag_number_confidence: number;
  overall_confidence: number;
  qc_status: QcStatus;
  discrepancies: string[];
  source_files: string[];
  queries?: string[];
  approved_at?: string;
};

export type BatchResult = {
  animals: AnimalRecord[];
  model?: string;
  processed_at?: string;
};

export type BatchScore = {
  correct: number;
  scored: number;
  unreadable: number;
  blank: number;
  records: number;
  approved: number;
  complete: boolean;
  percent: number | null;
};

// A saved batch: numbered per day, and versioned so two reviewers cannot overwrite each other.
export type BatchSession = { id: string; day: string; number: number; revision: number };

export type BatchSummary = { id: string; day: string; number: number; updated_at: string; score: BatchScore };

export type UploadedDocument = {
  id: string;
  file: File; // what is shown and sent to be read
  original: File; // as added; every turn starts from this, so quality is not lost twice
  turn?: Turn; // unset until the direction is checked or set by hand
  previewUrl: string;
};
