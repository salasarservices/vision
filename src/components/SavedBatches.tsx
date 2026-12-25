import { useEffect, useState } from "react";
import { batchName, dayName, deleteBatch, listBatches } from "../lib/api";
import type { BatchSummary } from "../types";

type Props = {
  onOpen: (id: string) => Promise<void>;
  onDeleted: (id: string) => void;
};

export default function SavedBatches({ onOpen, onDeleted }: Props) {
  const [batches, setBatches] = useState<BatchSummary[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = () => listBatches().then(setBatches).catch((reason: Error) => setError(reason.message));
  useEffect(() => { load(); }, []);

  async function run(id: string, action: () => Promise<void>) {
    setBusy(id);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy("");
    }
  }

  function remove(batch: BatchSummary) {
    if (!window.confirm(`Delete ${batchName(batch)}? Its records and scans are removed for good.`)) return;
    run(batch.id, async () => {
      await deleteBatch(batch.id);
      onDeleted(batch.id);
      await load();
    });
  }

  const days = [...new Set(batches?.map((batch) => batch.day))];

  return (
    <div className="saved">
      <h2>Saved batches</h2>
      {error && <p className="notice" role="alert">{error}</p>}
      {!batches && !error && <p className="muted">Loading…</p>}
      {batches?.length === 0 && <div className="card saved-day"><p>No saved batches yet. Upload scans to start one.</p></div>}
      {days.map((day) => {
        const ofDay = batches!.filter((batch) => batch.day === day);
        const records = ofDay.reduce((sum, batch) => sum + batch.score.records, 0);
        return (
          <div className="card saved-day" key={day}>
            <p className="muted">{dayName(day)}: {ofDay.length} batch{ofDay.length === 1 ? "" : "es"}, {records} record{records === 1 ? "" : "s"}</p>
            {ofDay.map((batch) => (
              <div className="saved-row" key={batch.id}>
                <button className="saved-open" disabled={Boolean(busy)} onClick={() => run(batch.id, () => onOpen(batch.id))}>
                  <b>Batch {batch.number}</b>
                  <span>{batch.score.records} record{batch.score.records === 1 ? "" : "s"}</span>
                  <span>{batch.score.approved} approved</span>
                  <span>{batch.score.complete
                    ? batch.score.percent === null ? "Nothing to score" : `Accuracy ${batch.score.percent}%`
                    : "In review"}</span>
                </button>
                <button disabled={Boolean(busy)} onClick={() => remove(batch)} aria-label={`Delete ${batchName(batch)}`}>Delete</button>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
