import { useEffect, useRef, useState } from "react";
import BatchBar, { type SaveState } from "./components/BatchBar";
import ReviewScreen from "./components/ReviewScreen";
import SavedBatches from "./components/SavedBatches";
import { batchName, createBatch, openBatch, updateBatch } from "./lib/api";
import { sortRecords, type SortOrder } from "./lib/sort";
import { FIELD_DEFINITIONS, type BatchResult, type BatchSession, type Turn, type UploadedDocument } from "./types";
import { buildXlsx } from "./lib/excel";
import { addTurn, isImage, rotateImage } from "./lib/rotate";
import { makeField, normalizeAnimal, TAG_WARNING, tagWarningOpen } from "./lib/qc";

const demoAnimal = normalizeAnimal({
  tag_number: makeField("000000000000", 0.97, ["demo-scan.jpg"]),
  fields: {
    name_of_breed: makeField("Jersey cross (CBJ)", 0.96, ["demo-scan.jpg"]),
    milk_yield_liters_per_day: makeField("9", 0.95, ["demo-scan.jpg"]),
    number_of_lactations: makeField("2", 0.98, ["demo-scan.jpg"]),
    type_of_breed: makeField("Crossbred", 0.97, ["demo-scan.jpg"]),
    date_of_tagging: makeField("04-11-2026", 0.91, ["demo-scan.jpg"], "Example field for the reviewer UI."),
    name_of_veterinary_surgeon: makeField("Sample Veterinarian", 0.95, ["demo-scan.jpg"]),
    origin_of_breed: makeField("[NOT RECORDED]", 0, ["demo-scan.jpg"]),
    vaccination_date: makeField("18-05-2026", 0.95, ["demo-scan.jpg"]),
  },
  tag_number_confidence: 0.97,
  overall_confidence: 0.91,
  discrepancies: ["Origin of breed is not available in the supplied source."],
  source_files: ["demo-scan.jpg"],
}, 0, ["demo-scan.jpg"]);

const EXTRACTION_CHUNK_SIZE = 5;
const COMPLETION_PAUSE_MS = 1400; // long enough to see the completion animation
const SAVE_DELAY_MS = 600; // waits for typing to pause before saving
const CHECK_SIDE_PX = 1200; // a smaller copy is enough to tell which way up a page is

type Progress = { done: number; total: number; checking?: boolean };

// Asks which way the page needs turning. If that fails, the scan is read as it is.
async function findTurn(file: File): Promise<Turn> {
  try {
    const form = new FormData();
    form.append("file", await rotateImage(file, 0, CHECK_SIDE_PX), file.name);
    const response = await fetch("/api/orientation", { method: "POST", body: form });
    if (!response.ok) return 0;
    const { rotate_clockwise: turn } = await response.json() as { rotate_clockwise?: number };
    return turn === 90 || turn === 180 || turn === 270 ? turn : 0;
  } catch {
    return 0;
  }
}

function ProgressCard({ done, total, checking, files }: Progress & { files: number }) {
  const complete = !checking && done === total;
  const step = checking ? `Checking page direction, ${done} of ${total} done` : `Reading group ${done + 1} of ${total}`;
  return (
    <div className={`card progress ${complete ? "complete" : ""}`}>
      {complete && (
        <svg className="progress-mark" viewBox="0 0 52 52" aria-hidden="true">
          <rect x="2" y="2" width="48" height="48" />
          <path d="M15 27l8 8 15-17" />
        </svg>
      )}
      <strong role="status">{complete ? `All ${files} file${files === 1 ? "" : "s"} read` : step}</strong>
      <div className="progress-bar" role="progressbar" aria-label="Upload batch progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <i style={{ width: `${(done / total) * 100}%` }} />
        {!complete && <b style={{ width: `${100 / total}%` }} />}
      </div>
      <p className="muted">{complete ? "Opening the review screen" : `${files} file${files === 1 ? "" : "s"} · keep this page open`}</p>
    </div>
  );
}

function App() {
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [batch, setBatch] = useState<BatchResult | null>(null);
  const [view, setView] = useState<"upload" | "review" | "saved">("upload");
  // Scans of the batch on screen; separate from the ones waiting to be uploaded.
  const [reviewDocuments, setReviewDocuments] = useState<UploadedDocument[]>([]);
  const [title, setTitle] = useState("");
  const [editable, setEditable] = useState(true);
  const [saveState, setSaveState] = useState<SaveState>("unsaved");
  const [saveError, setSaveError] = useState("");
  const session = useRef<BatchSession | null>(null);
  const pending = useRef<BatchResult | null>(null); // changes not yet sent
  const timer = useRef(0);
  const queue = useRef(Promise.resolve()); // saves go one at a time, in order
  const [progress, setProgress] = useState<Progress | null>(null);
  const processing = progress !== null;
  const [turning, setTurning] = useState(false);
  const [sort, setSort] = useState<SortOrder>("upload");
  const [message, setMessage] = useState("");

  function addDocuments(files: FileList | null) {
    if (!files) return;
    const next = Array.from(files)
      .filter((file) => file.type.startsWith("image/") || file.name.toLowerCase().endsWith(".pdf"))
      .map((file) => ({ id: crypto.randomUUID(), file, original: file, previewUrl: URL.createObjectURL(file) }));
    setDocuments((current) => [...current, ...next]);
    setMessage(next.length < files.length ? "Only JPG, PNG and PDF files were added." : "");
  }

  // Redraws one scan in the given direction and puts it in place of the old copy.
  async function turnDocument(doc: UploadedDocument, turn: Turn): Promise<UploadedDocument> {
    const file = await rotateImage(doc.original, turn);
    const next = { ...doc, file, turn, previewUrl: URL.createObjectURL(file) };
    setDocuments((items) => items.map((item) => (item.id === doc.id ? next : item)));
    URL.revokeObjectURL(doc.previewUrl);
    return next;
  }

  async function turnByHand(doc: UploadedDocument, by: 90 | -90) {
    setTurning(true);
    try {
      await turnDocument(doc, addTurn(doc.turn ?? 0, by));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not turn the scan.");
    } finally {
      setTurning(false);
    }
  }

  // Scans turned by hand keep that direction; the rest are checked first.
  async function makeUpright(): Promise<UploadedDocument[]> {
    const ready: UploadedDocument[] = [];
    for (let index = 0; index < documents.length; index += EXTRACTION_CHUNK_SIZE) {
      setProgress({ done: index, total: documents.length, checking: true });
      const group = documents.slice(index, index + EXTRACTION_CHUNK_SIZE);
      ready.push(...await Promise.all(group.map(async (doc) => (
        isImage(doc.original) ? turnDocument(doc, doc.turn ?? await findTurn(doc.original)) : doc
      ))));
    }
    return ready;
  }

  // Sends whatever has changed, after any save already on its way.
  function flush() {
    window.clearTimeout(timer.current);
    const target = session.current;
    const data = pending.current;
    if (!target || !data) return queue.current;
    pending.current = null;
    queue.current = queue.current.then(async () => {
      try {
        target.revision = (await updateBatch(target, data)).revision;
        if (session.current === target && !pending.current) setSaveState("saved");
      } catch (error) {
        if (session.current !== target) return;
        setSaveState("failed");
        setSaveError(error instanceof Error ? error.message : "Save failed.");
      }
    });
    return queue.current;
  }

  function changeBatch(next: BatchResult) {
    setBatch(next);
    if (!session.current) return;
    pending.current = next;
    setSaveState("saving");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_DELAY_MS);
  }

  async function saveNewBatch(next: BatchResult, scans: UploadedDocument[]) {
    session.current = null;
    pending.current = null;
    setTitle("New batch");
    setSaveState("saving");
    try {
      const created = await createBatch(next, scans);
      session.current = created;
      setTitle(batchName(created));
      setSaveState("saved");
      // Saved scans belong to this batch now, so the next upload starts empty.
      setDocuments([]);
    } catch (error) {
      setSaveState("failed");
      setSaveError(error instanceof Error ? error.message : "Save failed.");
    }
  }

  function retrySave() {
    if (!batch) return;
    if (session.current) changeBatch(batch);
    else saveNewBatch(batch, reviewDocuments);
  }

  async function openSaved(id: string) {
    await flush();
    const saved = await openBatch(id);
    session.current = saved.session;
    setTitle(batchName(saved.session));
    setBatch(saved.batch);
    setReviewDocuments(saved.documents);
    setEditable(false);
    setSaveState("saved");
    setView("review");
  }

  function forgetBatch(id: string) {
    if (session.current?.id !== id) return;
    session.current = null;
    pending.current = null;
    setBatch(null);
  }

  // Warns before closing the page while something is still unsaved.
  useEffect(() => {
    if (saveState !== "saving" && saveState !== "failed") return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveState]);

  async function processDocuments() {
    if (!documents.length) {
      setMessage("Add at least one scan first.");
      return;
    }
    setMessage("");
    try {
      await flush();
      const ready = await makeUpright();
      const chunks: UploadedDocument[][] = [];
      for (let index = 0; index < ready.length; index += EXTRACTION_CHUNK_SIZE) {
        chunks.push(ready.slice(index, index + EXTRACTION_CHUNK_SIZE));
      }
      const results: BatchResult[] = [];
      setProgress({ done: 0, total: chunks.length });
      for (let index = 0; index < chunks.length; index += 1) {
        const form = new FormData();
        chunks[index].forEach((doc) => form.append("files", doc.file, doc.file.name));
        const response = await fetch("/api/extract", { method: "POST", body: form });
        const payload = await response.json() as BatchResult & { error?: string };
        if (!response.ok) throw new Error(payload.error || `Extraction failed for group ${index + 1}.`);
        results.push(payload);
        setProgress({ done: index + 1, total: chunks.length });
      }
      await new Promise((resolve) => setTimeout(resolve, COMPLETION_PAUSE_MS));
      const sourceFiles = ready.map((doc) => doc.file.name);
      // The Worker numbers records from 1 in every chunk, so renumber across the whole batch.
      const animals = results
        .flatMap((result) => result.animals)
        .map((animal, index) => normalizeAnimal({ ...animal, id: `animal-${index + 1}` }, index, sourceFiles));
      const models = [...new Set(results.map((result) => result.model).filter(Boolean))];
      const result = { animals, model: models.join(", ") || undefined, processed_at: new Date().toISOString() };
      await saveNewBatch(result, ready);
      setBatch(result);
      setReviewDocuments(ready);
      setEditable(true);
      setView("review");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Extraction failed.");
    } finally {
      setProgress(null);
    }
  }

  async function loadDemo() {
    await flush();
    session.current = null;
    setTitle("Reviewer demo");
    setSaveState("unsaved");
    setReviewDocuments([]);
    setEditable(true);
    setBatch({ animals: [demoAnimal], model: "reviewer-ui-demo", processed_at: new Date().toISOString() });
    setView("review");
    setMessage("");
  }

  function removeDocument(documentId: string) {
    setDocuments((items) => {
      const removed = items.find((item) => item.id === documentId);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return items.filter((item) => item.id !== documentId);
    });
  }

  function download(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function exportJson() {
    if (!batch) return;
    const ordered = { ...batch, animals: sortRecords(batch.animals, sort) };
    download(new Blob([JSON.stringify(ordered, null, 2)], { type: "application/json" }), "livestock-insurance-qc.json");
  }

  // One row per animal: the nine captured details, then what the reviewer needs to know about them.
  function exportExcel() {
    if (!batch) return;
    const header = ["Tag Number", ...FIELD_DEFINITIONS.map((definition) => definition.label), "QC status", "QC notes"];
    const rows = sortRecords(batch.animals, sort).map((animal) => [
      animal.tag_number.value,
      ...FIELD_DEFINITIONS.map((definition) => animal.fields[definition.key].value),
      animal.qc_status,
      [...(tagWarningOpen(animal) ? [TAG_WARNING] : []), ...animal.discrepancies, ...(animal.queries ?? [])].join("; "),
    ]);
    const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    download(new Blob([buildXlsx([header, ...rows])], { type }), "livestock-insurance-qc.xlsx");
  }

  const reviewing = view === "review" && batch !== null && !processing;

  // Turning a scan under review changes only what is on screen.
  async function turnReviewed(doc: UploadedDocument, by: 90 | -90) {
    setTurning(true);
    try {
      const turn = addTurn(doc.turn ?? 0, by);
      const file = await rotateImage(doc.original, turn);
      const next = { ...doc, file, turn, previewUrl: URL.createObjectURL(file) };
      setReviewDocuments((items) => items.map((item) => (item.id === doc.id ? next : item)));
    } finally {
      setTurning(false);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <img src="https://ik.imagekit.io/salasarservices/Salasar-Logo-new.png" alt="Salasar Services" />
        <h1>vision <span>· Cattle insurance QC</span></h1>
        <div className="topbar-actions">
          <button onClick={loadDemo} disabled={processing}>Load reviewer demo</button>
          {view !== "upload" && !processing && <button onClick={() => { flush(); setView("upload"); }}>New upload batch</button>}
          {view !== "saved" && !processing && <button onClick={async () => { await flush(); setView("saved"); }}>Saved batches</button>}
          {!reviewing && !processing && batch && <button onClick={() => setView("review")}>Back to review</button>}
          <button onClick={exportJson} disabled={!batch || processing}>Export JSON</button>
          <button className="primary" onClick={exportExcel} disabled={!batch || processing}>Export Excel</button>
        </div>
      </header>

      <main>
        {view === "saved" && !processing ? (
          <SavedBatches onOpen={openSaved} onDeleted={forgetBatch} />
        ) : reviewing ? (
          <div className="review-wrap">
            <BatchBar title={title} animals={batch.animals} saveState={saveState} saveError={saveError} onRetry={retrySave}
              editable={editable} onEditable={(next) => { if (!next) flush(); setEditable(next); }} />
            <ReviewScreen key={batch.processed_at} batch={batch} documents={reviewDocuments} onChange={changeBatch} sort={sort} onSort={setSort} onTurn={turnReviewed} turning={turning} editable={editable} />
          </div>
        ) : (
          <div className="upload">
            <h2>Upload batch</h2>
            {progress ? <ProgressCard {...progress} files={documents.length} /> : <>
            <label
              className="dropzone"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => { event.preventDefault(); addDocuments(event.dataTransfer.files); }}
            >
              <input type="file" accept="image/*,.pdf" multiple onChange={(event) => addDocuments(event.target.files)} />
              <strong>Drop scans here or click to choose</strong>
              <small>JPG, PNG or PDF · read five at a time</small>
            </label>
            <div className="card file-list">
              {documents.length === 0 && <p>No files yet. Add scans to start.</p>}
              {documents.map((doc) => (
                <div className="file-row" key={doc.id}>
                  {isImage(doc.file) && <img src={doc.previewUrl} alt="" />}
                  <span>{doc.file.name}</span>
                  {isImage(doc.file) && <>
                    <button onClick={() => turnByHand(doc, -90)} disabled={turning} aria-label={`Turn ${doc.file.name} left`} title="Turn left">↺</button>
                    <button onClick={() => turnByHand(doc, 90)} disabled={turning} aria-label={`Turn ${doc.file.name} right`} title="Turn right">↻</button>
                  </>}
                  <button onClick={() => removeDocument(doc.id)} aria-label={`Remove ${doc.file.name}`}>×</button>
                </div>
              ))}
            </div>
            {saveState === "failed" && <p className="hint">The batch on screen is not saved. Go back and try again before extracting more.</p>}
            {message && <p className="notice" role="status">{message}</p>}
            <button className="primary wide" onClick={processDocuments} disabled={documents.length === 0 || turning}>
              Extract and review
            </button>
            </>}
            <p className="muted">API keys stay server-side. Nothing is approved automatically.</p>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
