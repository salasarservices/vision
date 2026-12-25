import { useEffect, useState } from "react";
import { FIELD_DEFINITIONS, type AnimalRecord, type BatchResult, type ExtractedField, type FieldKey, type UploadedDocument } from "../types";
import {
  confidencePercent, confirmValue, editField, fieldNeedsReview, isStandardTag, isUnreadableTag, markUnreadable, NOT_WRITTEN, reviewProgress, reviseRecord, TAG_WARNING, tagCheckFails, tagIsFlagged,
} from "../lib/qc";
import { SORT_LABELS, sortRecords, type SortOrder } from "../lib/sort";

type ReviewableFieldKey = FieldKey | "tag_number";
type StatusFilter = "All" | AnimalRecord["qc_status"];

const FILTERS: StatusFilter[] = ["All", "Hold", "Query", "Clear"];

const GROUPS: { title: string; keys: ReviewableFieldKey[] }[] = [
  { title: "Identification", keys: ["tag_number"] },
  { title: "Dates", keys: ["date_of_tagging", "vaccination_date"] },
  { title: "Animal", keys: ["name_of_breed", "type_of_breed", "origin_of_breed", "milk_yield_liters_per_day", "number_of_lactations"] },
  { title: "Veterinary", keys: ["name_of_veterinary_surgeon"] },
];

const FULL_WIDTH: ReviewableFieldKey[] = ["tag_number", "name_of_veterinary_surgeon"];

const labelFor = (key: ReviewableFieldKey) =>
  key === "tag_number" ? "Tag number" : FIELD_DEFINITIONS.find((definition) => definition.key === key)!.label;

const digitsOnly = (value: string) => value.replace(/[\s-]/g, "");

// Groups of four are easier to compare with handwriting than one long number.
const groupTag = (value: string) => (/^\d+$/.test(digitsOnly(value)) ? digitsOnly(value).match(/.{1,4}/g)!.join(" ") : value);

function reasonFor(key: ReviewableFieldKey, field: ExtractedField): string {
  if (key === "tag_number") {
    if (isUnreadableTag(field.value)) return "Type the full tag number from the scan, or mark it unreadable.";
    if (!isStandardTag(field.value)) {
      const tag = digitsOnly(field.value);
      const found = /^\d+$/.test(tag) ? `This tag has ${tag.length} digits, not 12.` : "This tag is not 12 digits.";
      return `${found} Check it against the scan.`;
    }
    if (tagCheckFails(field.value)) return `${TAG_WARNING} Compare each digit with the scan.`;
  }
  return field.note || "Check this value against the scan.";
}

type Props = {
  sort: SortOrder;
  onSort: (sort: SortOrder) => void;
  batch: BatchResult;
  documents: UploadedDocument[];
  onChange: (batch: BatchResult) => void;
  onTurn: (doc: UploadedDocument, by: 90 | -90) => void;
  turning: boolean;
  editable: boolean;
};

export default function ReviewScreen({ batch, documents, onChange, sort, onSort, onTurn, turning, editable }: Props) {
  // Selection follows the record, not its position, so sorting and edits never switch records.
  const [selectedId, setSelectedId] = useState(() => sortRecords(batch.animals, sort)[0]?.id);
  const [filter, setFilter] = useState<StatusFilter>("All");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [zoom, setZoom] = useState(100);
  const [queryText, setQueryText] = useState<string | null>(null);
  const [hint, setHint] = useState("");

  const records = sortRecords(batch.animals, sort);
  const index = Math.max(0, records.findIndex((animal) => animal.id === selectedId));
  const record = records[index];
  const matches = (animal: AnimalRecord) =>
    (filter === "All" || animal.qc_status === filter) && digitsOnly(animal.tag_number.value).includes(digitsOnly(search));
  const visible = records.filter(matches);
  const sources = record ? documents.filter((doc) => record.source_files.includes(doc.file.name)) : [];
  const available = sources.length ? sources : documents;
  const doc = available.find((item) => item.file.name === source) ?? available[0];

  function select(id: string) {
    setSelectedId(id);
    setSource("");
    setQueryText(null);
    setHint("");
  }

  function step(direction: 1 | -1) {
    if (!visible.length) return;
    const position = visible.findIndex((animal) => animal.id === record.id);
    const next = position < 0 ? 0 : (position + direction + visible.length) % visible.length;
    select(visible[next].id);
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!record) return;
      if (editable && event.ctrlKey && event.key === "Enter") {
        event.preventDefault();
        approve();
      } else if (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        step(event.key === "ArrowDown" ? 1 : -1);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    document.querySelector(".record.active")?.scrollIntoView({ block: "nearest" });
  }, [selectedId, sort]);

  if (!record) {
    return <div className="empty card">No records were found in these scans. Check the files and upload them again.</div>;
  }

  function update(next: AnimalRecord) {
    onChange({ ...batch, animals: batch.animals.map((animal) => (animal.id === next.id ? next : animal)) });
  }

  function changeField(key: ReviewableFieldKey, change: (field: ExtractedField) => ExtractedField) {
    setHint("");
    update(reviseRecord(record, key === "tag_number"
      ? { tag_number: change(record.tag_number) }
      : { fields: { ...record.fields, [key]: change(record.fields[key]) } }));
  }

  function approve() {
    const { open } = reviewProgress(record);
    if (open) {
      setHint(`${open} field${open === 1 ? "" : "s"} still to check.`);
      document.querySelector<HTMLInputElement>(".field.flagged input")?.focus();
      return;
    }
    update({ ...record, approved_at: new Date().toISOString() });
    const pending = records.filter((animal) => animal.id !== record.id && !animal.approved_at && matches(animal));
    const next = pending.find((animal) => records.indexOf(animal) > index) ?? pending[0];
    if (next) select(next.id);
    else setHint(filter === "All" && !search ? "All records are approved. Export the batch." : "Nothing left to approve in this view.");
  }

  function addQuery() {
    const text = queryText?.trim();
    if (!text) {
      setHint("Write what needs to be queried.");
      return;
    }
    update(reviseRecord(record, { queries: [...(record.queries ?? []), text] }));
    setQueryText(null);
    setHint("");
  }

  const fieldFor = (key: ReviewableFieldKey) => (key === "tag_number" ? record.tag_number : record.fields[key]);
  const isFlagged = (key: ReviewableFieldKey) =>
    key === "tag_number" ? tagIsFlagged(record) : fieldNeedsReview(record.fields[key], key);
  const flagged = GROUPS.flatMap((group) => group.keys).filter(isFlagged);
  const { open, done } = reviewProgress(record);
  const approved = batch.animals.filter((animal) => animal.approved_at).length;
  const count = (status: StatusFilter) =>
    status === "All" ? batch.animals.length : batch.animals.filter((animal) => animal.qc_status === status).length;
  const isPdf = doc?.file.type === "application/pdf";
  const hasNotes = record.discrepancies.length > 0 || Boolean(record.queries?.length);

  return (
    <div className="review">
      <nav className="card column" aria-label="Tags">
        <div className="panel-head">
          <div className="title-row"><h2 className="panel-title">Tags</h2><span className="muted">{approved} of {batch.animals.length} approved</span></div>
          <div className="bar"><i style={{ width: `${(approved / batch.animals.length) * 100}%` }} /></div>
          <div className="filters" role="group" aria-label="Show by status">
            {FILTERS.map((status) => (
              <button key={status} className={`${status} ${filter === status ? "on" : ""}`} aria-pressed={filter === status} onClick={() => setFilter(status)}>
                <b>{count(status)}</b>{status}
              </button>
            ))}
          </div>
          <input className="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search tag number" aria-label="Search tag number" />
          <label className="sort">
            Sort by
            <select value={sort} onChange={(event) => onSort(event.target.value as SortOrder)}>
              {Object.entries(SORT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        <div className="scroll">
          {visible.map((animal) => (
            <button key={animal.id} className={`record ${animal.id === record.id ? "active" : ""}`} onClick={() => select(animal.id)}>
              <span className="serial">{records.indexOf(animal) + 1}</span>
              <span className="record-tag">
                {animal.tag_number.value ? groupTag(animal.tag_number.value) : "Unreadable tag"}
                <small>Tagged {animal.fields.date_of_tagging.value === NOT_WRITTEN ? "date not written" : animal.fields.date_of_tagging.value}</small>
              </span>
              <span className={`chip ${animal.qc_status}`}>{animal.approved_at ? "✓ " : ""}{animal.qc_status}</span>
            </button>
          ))}
          {!visible.length && <p className="none">No tags match. Clear the search or choose All.</p>}
        </div>
      </nav>

      <section className="card column" aria-label="Source scan">
        <div className="toolbar">
          <div className="tabs">
            {available.map((item) => (
              <button key={item.id} className={item.id === doc?.id ? "active" : ""} onClick={() => setSource(item.file.name)}>{item.file.name}</button>
            ))}
          </div>
          {doc && !isPdf && <>
            {/* Saved scans are only held on the server, so they cannot be redrawn here. */}
            {doc.original.size > 0 && <>
              <button onClick={() => onTurn(doc, -90)} disabled={turning} aria-label="Turn scan left" title="Turn left">↺</button>
              <button onClick={() => onTurn(doc, 90)} disabled={turning} aria-label="Turn scan right" title="Turn right">↻</button>
            </>}
            <button onClick={() => setZoom((value) => Math.max(50, value - 25))} aria-label="Zoom out">−</button>
            <span className="zoom">{zoom}%</span>
            <button onClick={() => setZoom((value) => Math.min(300, value + 25))} aria-label="Zoom in">+</button>
            <button onClick={() => setZoom(100)}>Fit</button>
          </>}
        </div>
        <div
          key={doc?.id}
          className={`stage scroll ${doc && !isPdf ? "pan" : ""}`}
          onPointerMove={(event) => { if (event.buttons === 1) event.currentTarget.scrollBy(-event.movementX, -event.movementY); }}
        >
          {!doc && <p>No source scan is attached to this record.</p>}
          {doc && isPdf && <iframe title={`Source document ${doc.file.name}`} src={doc.previewUrl} />}
          {doc && !isPdf && <img draggable={false} src={doc.previewUrl} alt={`Source scan ${doc.file.name}`} style={{ width: `${zoom}%` }} />}
        </div>
      </section>

      <section className="card column" aria-label="Extracted record">
        <div className="panel-head">
          <div className="title-row">
            <span className="muted">Record {index + 1} of {records.length}</span>
            <span className={`chip ${record.qc_status}`}>{record.qc_status}</span>
          </div>
          <h2 className="tag-readout">{record.tag_number.value ? groupTag(record.tag_number.value) : "Unreadable tag"}</h2>
          <p className="muted">Read confidence: tag {confidencePercent(record.tag_number_confidence)}%, record {confidencePercent(record.overall_confidence)}%</p>
          {open + done > 0 && <>
            <p>{done} of {open + done} flagged fields checked</p>
            <div className="bar"><i style={{ width: `${(done / (open + done)) * 100}%` }} /></div>
          </>}
        </div>

        <div className="scroll" key={record.id}>
          <div className={`checks ${flagged.length || hasNotes ? "attention" : ""}`}>
            <h3>{flagged.length ? "Check before you approve" : hasNotes ? "Read this before you approve" : "Quick check"}</h3>
            <ul>
              {flagged.map((key) => (
                <li key={key}>
                  <button className="link" onClick={() => document.getElementById(key)?.focus()}>{labelFor(key)}</button>: {reasonFor(key, fieldFor(key))}
                </li>
              ))}
              {record.discrepancies.map((note, position) => <li key={`note-${position}`}>{note}</li>)}
              {record.queries?.map((query, position) => (
                <li key={`query-${position}`}>
                  <b>Your query:</b> {query}{" "}
                  {editable && <button className="link" onClick={() => update(reviseRecord(record, { queries: record.queries!.filter((_, item) => item !== position) }))}>Remove</button>}
                </li>
              ))}
              <li>Compare the tag number with the scan, digit by digit.</li>
            </ul>
          </div>

          {GROUPS.map((group) => (
            <div key={group.title}>
              <h3>{group.title}</h3>
              <div className="group-fields">
                {group.keys.map((key) => {
                  const field = fieldFor(key);
                  const needsCheck = isFlagged(key);
                  const unreadable = key === "tag_number" && isUnreadableTag(field.value);
                  return (
                    <div className={`field ${needsCheck ? "flagged" : ""} ${FULL_WIDTH.includes(key) ? "full" : ""}`} key={key}>
                      <div className="field-label">
                        <label htmlFor={key}>{labelFor(key)}</label>
                        {needsCheck && <span className="chip Query">Check</span>}
                        {!needsCheck && field.confirmed_at && <span className="chip Clear">Confirmed</span>}
                        {editable && !field.flags.includes("unreadable") && <button className="mark" onClick={() => changeField(key, markUnreadable)} title="The page cannot be made out">Unreadable</button>}
                      </div>
                      <div className="field-row">
                        <input
                          id={key}
                          readOnly={!editable}
                          value={field.value === NOT_WRITTEN ? "" : field.value}
                          placeholder={NOT_WRITTEN}
                          onChange={(event) => changeField(key, (current) => editField(current, event.target.value))}
                          onKeyDown={(event) => { if (editable && event.key === "Enter" && !event.ctrlKey && needsCheck && !unreadable) changeField(key, confirmValue); }}
                        />
                        {editable && needsCheck && !unreadable && <button onClick={() => changeField(key, confirmValue)}>Confirm</button>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {queryText !== null && (
          <form className="query-form" onSubmit={(event) => { event.preventDefault(); addQuery(); }}>
            <input autoFocus value={queryText} onChange={(event) => { setQueryText(event.target.value); setHint(""); }} placeholder="What needs to be queried?" aria-label="Query" />
            <button type="submit">Add</button>
            <button type="button" onClick={() => { setQueryText(null); setHint(""); }}>Cancel</button>
          </form>
        )}
        {hint && <p className="hint" role="status">{hint}</p>}
        {editable && <p className="keys"><kbd>Enter</kbd> confirm · <kbd>Ctrl Enter</kbd> approve · <kbd>Alt ↑ ↓</kbd> move</p>}
        {editable && <div className="actions">
          <button onClick={() => setQueryText("")}>Raise query</button>
          <button className="primary" onClick={approve}>{record.approved_at ? "Approved ✓ · next" : "Approve and next"}</button>
        </div>}
      </section>
    </div>
  );
}
