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
  | "validation";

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

export type UploadedDocument = {
  id: string;
  file: File;
  previewUrl: string;
};
