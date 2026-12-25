import type { AnimalRecord, ExtractedField, FieldKey } from "../types";
import type { ExportedHandler } from "@cloudflare/workers-types";
import { makeField, normalizeAnimal } from "../lib/qc";
import { batches, type StorageEnv } from "./batches";

type Env = StorageEnv & {
  ASSETS: { fetch(request: Request): Promise<Response> };
  ANTHROPIC_API_KEY?: string;
  CLAUDE_MODEL?: string;
};

const EXTRACTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["animals"],
  properties: {
    animals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tag_number", "fields", "tag_number_confidence", "overall_confidence", "discrepancies", "source_files"],
        properties: {
          tag_number: { type: "string" },
          fields: {
            type: "object",
            additionalProperties: false,
            required: ["name_of_breed", "milk_yield_liters_per_day", "number_of_lactations", "type_of_breed", "date_of_tagging", "name_of_veterinary_surgeon", "origin_of_breed", "vaccination_date"],
            properties: {
              name_of_breed: { type: "string" },
              milk_yield_liters_per_day: { type: "string" },
              number_of_lactations: { type: "string" },
              type_of_breed: { type: "string" },
              date_of_tagging: { type: "string" },
              name_of_veterinary_surgeon: { type: "string" },
              origin_of_breed: { type: "string" },
              vaccination_date: { type: "string" },
            },
          },
          tag_number_confidence: { type: "number" },
          overall_confidence: { type: "number" },
          discrepancies: { type: "array", items: { type: "string" } },
          source_files: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
} as const;

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function extractionPrompt(fileNames: string): string {
  return `You are extracting livestock insurance data from handwritten Indian cattle forms and diary pages.

Return one animal object for every distinct TAG NUMBER. Never merge animals. Match every field to the correct tag number and preserve the source filename in source_files.

Required fields per animal:
- tag_number
- name_of_breed
- milk_yield_liters_per_day
- number_of_lactations
- type_of_breed
- date_of_tagging
- name_of_veterinary_surgeon
- origin_of_breed
- vaccination_date

Accuracy rules:
- Transcribe what is visibly written. Do not infer missing values from repeated patterns or nearby records.
- If a field is blank, or the page has no line for it, return "Not written". Do not add a discrepancy just because a field is not written.
- Writing that shows through from the back of the page (often faint or mirrored), or that is struck out, is not written for this animal. Never use it.
- If handwriting or a code is ambiguous, preserve the best visible reading and mention the ambiguity in discrepancies.
- For the controlled breed-code mapping used by this batch, return 'Jersey cross (CBJ)' for a clearly visible 'CBJ', and 'Holstein Friesian cross (CBH)' or 'Holstein Friesian cross (CBHF)' for the corresponding clearly visible code. Do not apply these mappings when the code is uncertain.
- Keep 'UGS' and 'PJ' as raw breed codes; do not expand them or infer that either is crossbred. Return 'Not written' for their Type of Breed unless the form states it.
- Return 'Crossbred' for Type of Breed when the visible breed is explicitly a Jersey or Holstein Friesian cross, including the controlled mappings above. Otherwise transcribe an explicit Type of Breed value or return 'Not written' when the form does not state it.
- Keep Dry and Nil/NO as text; do not convert them to zero.
- Dates should be returned exactly as read, preferably DD-MM-YYYY. Do not correct a date using the visit date.
- Set tag_number_confidence and overall_confidence between 0 and 1. These are legibility confidence scores, not validity scores.
- If a tag digit is uncertain, use the visible candidate only if one reading is clearly stronger; otherwise leave the uncertain digit as ? and add a discrepancy.
- Do not output owner names, mobile numbers, Aadhaar numbers, premiums, or other fields not requested.

The uploaded files are: ${fileNames}
`;
}

async function askClaude(env: Env, content: Array<Record<string, unknown>>, schema: object, maxTokens: number): Promise<{ text: string; error?: string }> {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: env.CLAUDE_MODEL || "claude-sonnet-5-5",
      max_tokens: maxTokens,
      messages: [{ role: "user", content }],
      output_config: { format: { type: "json_schema", schema } },
    }),
  });
  const body = await response.json() as { content?: Array<{ type: string; text?: string }>; error?: { message?: string } };
  if (!response.ok) return { text: "", error: body.error?.message || "Extraction failed." };
  return { text: body.content?.find((block) => block.type === "text")?.text || "{}" };
}

const ORIENTATION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["rotate_clockwise"],
  properties: { rotate_clockwise: { type: "integer", enum: [0, 90, 180, 270] } },
} as const;

const ORIENTATION_PROMPT = `This is a photo of a handwritten diary page or a printed form. How many degrees clockwise must the photo be turned so that the main writing reads upright, left to right? Judge by the page that fills most of the photo, not by neighbouring pages or papers underneath. Answer 0 if it is already upright.`;

// Which way a single scan needs turning, asked before the fields are read.
async function orientation(request: Request, env: Env): Promise<Response> {
  if (!env.ANTHROPIC_API_KEY) {
    return Response.json({ error: "ANTHROPIC_API_KEY is not configured on this Worker." }, { status: 503 });
  }
  const file = (await request.formData()).get("file");
  if (!(file instanceof File)) return Response.json({ error: "Upload one image." }, { status: 400 });
  const data = base64(new Uint8Array(await file.arrayBuffer()));
  const content = [
    { type: "image", source: { type: "base64", media_type: file.type || "image/jpeg", data } },
    { type: "text", text: ORIENTATION_PROMPT },
  ];
  const { text, error } = await askClaude(env, content, ORIENTATION_SCHEMA, 2000);
  if (error) return Response.json({ error }, { status: 502 });
  return Response.json(JSON.parse(text));
}

async function extract(request: Request, env: Env): Promise<Response> {
  if (!env.ANTHROPIC_API_KEY) {
    return Response.json({ error: "ANTHROPIC_API_KEY is not configured on this Worker." }, { status: 503 });
  }
  const form = await request.formData();
  const files = form.getAll("files").filter((value): value is File => value instanceof File);
  if (files.length === 0) return Response.json({ error: "Upload at least one image or PDF." }, { status: 400 });

  const content: Array<Record<string, unknown>> = [];
  for (const file of files) {
    const mime = file.type || (file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
    const data = base64(new Uint8Array(await file.arrayBuffer()));
    if (mime === "application/pdf") {
      content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data } });
    } else {
      content.push({ type: "image", source: { type: "base64", media_type: mime, data } });
    }
  }
  content.push({ type: "text", text: extractionPrompt(files.map((file) => file.name).join(", ")) });

  const { text, error } = await askClaude(env, content, EXTRACTION_SCHEMA, 12000);
  if (error) return Response.json({ error }, { status: 502 });
  const parsed = JSON.parse(text) as { animals?: Array<Record<string, unknown>> };
  const sourceFiles = files.map((file) => file.name);
  const animals: AnimalRecord[] = (parsed.animals || []).map((item, index) => {
    const rawFields = (item.fields || {}) as Record<string, string>;
    const fields = Object.fromEntries(Object.entries(rawFields).map(([key, value]) => [key, makeField(value, Number(item.overall_confidence || 0), sourceFiles)])) as Record<FieldKey, ExtractedField>;
    return normalizeAnimal({
      id: `animal-${index + 1}`,
      tag_number: makeField(item.tag_number, Number(item.tag_number_confidence || 0), sourceFiles),
      fields,
      tag_number_confidence: Number(item.tag_number_confidence || 0),
      overall_confidence: Number(item.overall_confidence || 0),
      discrepancies: Array.isArray(item.discrepancies) ? item.discrepancies.map(String) : [],
      source_files: Array.isArray(item.source_files) ? item.source_files.map(String) : sourceFiles,
    }, index, sourceFiles);
  });
  return Response.json({ animals, model: env.CLAUDE_MODEL || "claude-sonnet-5-5", processed_at: new Date().toISOString() });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") return Response.json({ ok: true, service: "livestock-insurance-ocr" });
    if (url.pathname === "/api/batches" || url.pathname.startsWith("/api/batches/")) {
      try {
        return await batches(request, env, url.pathname.slice("/api/batches".length));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected storage error.";
        return Response.json({ error: message }, { status: 500 });
      }
    }
    if (url.pathname === "/api/orientation" && request.method === "POST") {
      try {
        return await orientation(request, env);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected direction check error.";
        return Response.json({ error: message }, { status: 500 });
      }
    }
    if (url.pathname === "/api/extract" && request.method === "POST") {
      try {
        return await extract(request, env);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected extraction error.";
        return Response.json({ error: message }, { status: 500 });
      }
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
