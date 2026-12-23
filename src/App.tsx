import { useState } from "react";
import ReviewScreen from "./components/ReviewScreen";
import { sortRecords, type SortOrder } from "./lib/sort";
import { FIELD_DEFINITIONS, type BatchResult, type UploadedDocument } from "./types";
import { buildXlsx } from "./lib/excel";
import { makeField, normalizeAnimal } from "./lib/qc";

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

function ProgressCard({ done, total, files }: { done: number; total: number; files: number }) {
  const complete = done === total;
  return (
    <div className={`card progress ${complete ? "complete" : ""}`}>
      {complete && (
        <svg className="progress-mark" viewBox="0 0 52 52" aria-hidden="true">
          <rect x="2" y="2" width="48" height="48" />
          <path d="M15 27l8 8 15-17" />
        </svg>
      )}
      <strong role="status">{complete ? `All ${files} file${files === 1 ? "" : "s"} read` : `Reading group ${done + 1} of ${total}`}</strong>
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
  const [view, setView] = useState<"upload" | "review">("upload");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const processing = progress !== null;
  const [sort, setSort] = useState<SortOrder>("upload");
  const [message, setMessage] = useState("");

  function addDocuments(files: FileList | null) {
    if (!files) return;
    const next = Array.from(files)
      .filter((file) => file.type.startsWith("image/") || file.name.toLowerCase().endsWith(".pdf"))
      .map((file) => ({ id: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file) }));
    setDocuments((current) => [...current, ...next]);
    setMessage(next.length < files.length ? "Only JPG, PNG and PDF files were added." : "");
  }

  async function processDocuments() {
    if (!documents.length) {
      setMessage("Add at least one scan first.");
      return;
    }
    setMessage("");
    try {
      const chunks: UploadedDocument[][] = [];
      for (let index = 0; index < documents.length; index += EXTRACTION_CHUNK_SIZE) {
        chunks.push(documents.slice(index, index + EXTRACTION_CHUNK_SIZE));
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
      const sourceFiles = documents.map((doc) => doc.file.name);
      // The Worker numbers records from 1 in every chunk, so renumber across the whole batch.
      const animals = results
        .flatMap((result) => result.animals)
        .map((animal, index) => normalizeAnimal({ ...animal, id: `animal-${index + 1}` }, index, sourceFiles));
      const models = [...new Set(results.map((result) => result.model).filter(Boolean))];
      setBatch({ animals, model: models.join(", ") || undefined, processed_at: new Date().toISOString() });
      setView("review");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Extraction failed.");
    } finally {
      setProgress(null);
    }
  }

  function loadDemo() {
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
      [...animal.discrepancies, ...(animal.queries ?? [])].join("; "),
    ]);
    const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    download(new Blob([buildXlsx([header, ...rows])], { type }), "livestock-insurance-qc.xlsx");
  }

  const reviewing = view === "review" && batch !== null && !processing;

  return (
    <div className="app">
      <header className="topbar">
        <img src="https://ik.imagekit.io/salasarservices/Salasar-Logo-new.png" alt="Salasar Services" />
        <h1>vision <span>· Cattle insurance QC</span></h1>
        <div className="topbar-actions">
          <button onClick={loadDemo} disabled={processing}>Load reviewer demo</button>
          {reviewing && <button onClick={() => setView("upload")}>New upload batch</button>}
          {!reviewing && !processing && batch && <button onClick={() => setView("review")}>Back to review</button>}
          <button onClick={exportJson} disabled={!batch || processing}>Export JSON</button>
          <button className="primary" onClick={exportExcel} disabled={!batch || processing}>Export Excel</button>
        </div>
      </header>

      <main>
        {reviewing ? (
          <ReviewScreen key={batch.processed_at} batch={batch} documents={documents} onChange={setBatch} sort={sort} onSort={setSort} />
        ) : (
          <div className="upload">
            <h2>Upload batch</h2>
            {progress ? <ProgressCard done={progress.done} total={progress.total} files={documents.length} /> : <>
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
                  <span>{doc.file.name}</span>
                  <button onClick={() => removeDocument(doc.id)} aria-label={`Remove ${doc.file.name}`}>×</button>
                </div>
              ))}
            </div>
            {batch && <p className="hint">Extracting again replaces the current review. Export it first.</p>}
            {message && <p className="notice" role="status">{message}</p>}
            <button className="primary wide" onClick={processDocuments} disabled={documents.length === 0}>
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
