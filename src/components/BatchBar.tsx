import { scoreBatch } from "../lib/accuracy";
import type { AnimalRecord } from "../types";

export type SaveState = "saving" | "saved" | "failed" | "unsaved";

type Props = {
  title: string;
  animals: AnimalRecord[];
  saveState: SaveState;
  saveError: string;
  onRetry: () => void;
  editable: boolean;
  onEditable: (editable: boolean) => void;
};

const SAVE_TEXT: Record<SaveState, string> = {
  saving: "Saving…",
  saved: "Saved",
  failed: "Not saved",
  unsaved: "Demo, not saved",
};

// The batch being looked at: its name, whether it is safe, and how well it was read.
export default function BatchBar({ title, animals, saveState, saveError, onRetry, editable, onEditable }: Props) {
  const score = scoreBatch(animals);
  return (
    <div className="card batch-bar">
      <h2>{title}</h2>
      <span className={`muted ${saveState === "failed" ? "failed" : ""}`} role="status">
        {SAVE_TEXT[saveState]}{saveState === "failed" && saveError ? `: ${saveError}` : ""}
      </span>
      {saveState === "failed" && <button onClick={onRetry}>Try again</button>}
      <p className="score">
        {score.complete ? <>
          <b>Overall accuracy {score.percent === null ? "not available" : `${score.percent}%`}</b>
          <span className="muted">
            {score.correct} of {score.scored} written values read correctly. Left out: {score.unreadable} unreadable, {score.blank} not written.
          </span>
        </> : <span className="muted">Accuracy appears once every record is approved ({score.approved} of {score.records}).</span>}
      </p>
      {editable
        ? saveState !== "unsaved" && <button onClick={() => onEditable(false)}>Done editing</button>
        : <button className="primary" onClick={() => onEditable(true)}>Edit</button>}
    </div>
  );
}
