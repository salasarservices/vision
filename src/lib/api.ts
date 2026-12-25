// The browser's side of saved batches.
import type { BatchResult, BatchSession, BatchSummary, UploadedDocument } from "../types";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || `The server replied ${response.status}.`);
  return payload;
}

export function createBatch(batch: BatchResult, documents: UploadedDocument[]): Promise<BatchSession> {
  const form = new FormData();
  form.append("batch", JSON.stringify(batch));
  documents.forEach((doc) => form.append("files", doc.file, doc.file.name));
  return call("/api/batches", { method: "POST", body: form });
}

export function updateBatch(session: BatchSession, batch: BatchResult): Promise<{ revision: number }> {
  return call(`/api/batches/${session.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision: session.revision, batch }),
  });
}

export async function listBatches(): Promise<BatchSummary[]> {
  return (await call<{ batches: BatchSummary[] }>("/api/batches")).batches;
}

export async function openBatch(id: string) {
  const { files, batch, ...session } = await call<
    BatchSession & { batch: BatchResult; files: { name: string; type: string }[] }
  >(`/api/batches/${id}`);
  // The scans stay on the server and are shown from there; only their names and types are needed here.
  const documents: UploadedDocument[] = files.map((file, index) => {
    const empty = new File([], file.name, { type: file.type });
    return { id: `${id}-${index}`, file: empty, original: empty, previewUrl: `/api/batches/${id}/files/${index}` };
  });
  return { session, batch, documents };
}

export function deleteBatch(id: string): Promise<unknown> {
  return call(`/api/batches/${id}`, { method: "DELETE" });
}

export function batchName({ day, number }: { day: string; number: number }): string {
  return `${dayName(day)} · Batch ${number}`;
}

export function dayName(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "2-digit", month: "long", year: "numeric", timeZone: "UTC",
  });
}
