// Saved upload batches: records in D1, scans in R2.
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { scoreBatch } from "../lib/accuracy";
import type { BatchResult } from "../types";

export type StorageEnv = { DB?: D1Database; SCANS?: R2Bucket };

type StoredFile = { name: string; type: string };
type Row = { id: string; day: string; number: number; revision: number; updated_at: string; files: string; summary: string; data: string };

// Anything else is served as a plain download, so an uploaded page can never run as part of this site.
const SHOWN_TYPES = ["image/jpeg", "image/png", "application/pdf"];
const INDIA_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const fail = (error: string, status: number) => Response.json({ error }, { status });
const fileKey = (id: string, index: number) => `${id}/${index}`;

async function ensureTables(db: D1Database) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS batches (id TEXT PRIMARY KEY, day TEXT NOT NULL, number INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL, files TEXT NOT NULL, summary TEXT NOT NULL, data TEXT NOT NULL)"),
    // Kept apart from the batches, so a deleted batch's number is never given out again.
    db.prepare("CREATE TABLE IF NOT EXISTS day_numbers (day TEXT PRIMARY KEY, last INTEGER NOT NULL)"),
  ]);
}

function isBatch(value: unknown): value is BatchResult {
  return typeof value === "object" && value !== null && Array.isArray((value as BatchResult).animals);
}

async function create(request: Request, db: D1Database, scans: R2Bucket): Promise<Response> {
  const form = await request.formData();
  const batch: unknown = JSON.parse(String(form.get("batch") || "null"));
  if (!isBatch(batch)) return fail("No batch was sent.", 400);
  const uploads = form.getAll("files").filter((value): value is File => value instanceof File);

  const id = crypto.randomUUID();
  const now = new Date();
  const day = new Date(now.getTime() + INDIA_OFFSET_MS).toISOString().slice(0, 10);
  const files: StoredFile[] = uploads.map((file) => ({
    name: file.name,
    type: SHOWN_TYPES.includes(file.type) ? file.type : "application/octet-stream",
  }));
  const summary = scoreBatch(batch.animals);

  try {
    for (const [index, file] of uploads.entries()) {
      await scans.put(fileKey(id, index), await file.arrayBuffer());
    }
    const counter = await db
      .prepare("INSERT INTO day_numbers (day, last) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET last = last + 1 RETURNING last")
      .bind(day)
      .first<{ last: number }>();
    const number = counter!.last;
    await db
      .prepare("INSERT INTO batches (id, day, number, created_at, updated_at, revision, files, summary, data) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)")
      .bind(id, day, number, now.toISOString(), now.toISOString(), JSON.stringify(files), JSON.stringify(summary), JSON.stringify(batch))
      .run();
    return Response.json({ id, day, number, revision: 1 });
  } catch (error) {
    // Do not leave scans behind for a batch that was never recorded.
    if (files.length) await scans.delete(files.map((_, index) => fileKey(id, index)));
    throw error;
  }
}

async function list(db: D1Database): Promise<Response> {
  const { results } = await db
    .prepare("SELECT id, day, number, updated_at, summary FROM batches ORDER BY day DESC, number DESC")
    .all<Pick<Row, "id" | "day" | "number" | "updated_at" | "summary">>();
  return Response.json({ batches: results.map(({ summary, ...row }) => ({ ...row, score: JSON.parse(summary) })) });
}

async function update(request: Request, db: D1Database, id: string): Promise<Response> {
  const { revision, batch } = await request.json() as { revision?: number; batch?: unknown };
  if (!isBatch(batch) || typeof revision !== "number") return fail("No batch was sent.", 400);

  // The revision stops one reviewer silently overwriting another's changes.
  const result = await db
    .prepare("UPDATE batches SET data = ?, summary = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
    .bind(JSON.stringify(batch), JSON.stringify(scoreBatch(batch.animals)), new Date().toISOString(), id, revision)
    .run();
  if (result.meta.changes) return Response.json({ revision: revision + 1 });

  const exists = await db.prepare("SELECT 1 FROM batches WHERE id = ?").bind(id).first();
  return exists
    ? fail("This batch was changed somewhere else. Open it again from Saved batches.", 409)
    : fail("This batch has been deleted.", 404);
}

// Handles /api/batches and everything under it.
export async function batches(request: Request, env: StorageEnv, path: string): Promise<Response> {
  const { DB: db, SCANS: scans } = env;
  if (!db || !scans) return fail("Saved batches are not set up on this Worker.", 503);
  await ensureTables(db);

  const [id, part, index] = path.split("/").filter(Boolean);
  const method = request.method;

  if (!id) {
    if (method === "GET") return list(db);
    if (method === "POST") return create(request, db, scans);
    return fail("Not allowed.", 405);
  }
  if (method === "PUT" && !part) return update(request, db, id);

  const row = await db.prepare("SELECT * FROM batches WHERE id = ?").bind(id).first<Row>();
  if (!row) return fail("This batch has been deleted.", 404);
  const files = JSON.parse(row.files) as StoredFile[];

  if (method === "GET" && part === "files") {
    const file = files[Number(index)];
    const object = file ? await scans.get(fileKey(id, Number(index))) : null;
    if (!file || !object) return fail("Scan not found.", 404);
    return new Response(await object.arrayBuffer(), {
      headers: { "content-type": file.type, "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
    });
  }
  if (method === "GET" && !part) {
    return Response.json({ id, day: row.day, number: row.number, revision: row.revision, files, batch: JSON.parse(row.data) });
  }
  if (method === "DELETE" && !part) {
    // Scans go first: if that fails the batch is still listed and can be deleted again.
    if (files.length) await scans.delete(files.map((_, i) => fileKey(id, i)));
    await db.prepare("DELETE FROM batches WHERE id = ?").bind(id).run();
    return Response.json({ deleted: true });
  }
  return fail("Not allowed.", 405);
}
