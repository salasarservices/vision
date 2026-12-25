// Keeps one batch on screen in step with its saved copy.
import type { BatchResult, BatchSession } from "../types";

export type SaveState = "saving" | "saved" | "failed" | "unsaved";

const SAVE_DELAY_MS = 600; // waits for typing to pause before saving

type Options = {
  batch: BatchResult;
  session: BatchSession | null; // null until the batch has first been saved
  create: (batch: BatchResult) => Promise<BatchSession>;
  update: (session: BatchSession, batch: BatchResult) => Promise<{ revision: number }>;
  onState: (state: SaveState, error?: string) => void;
  onCreated: (session: BatchSession) => void;
};

export type BatchSaver = ReturnType<typeof batchSaver>;

export function batchSaver({ batch, session, create, update, onState, onCreated }: Options) {
  let latest = batch;
  let stored = session;
  let changes = session ? 0 : 1; // a new batch has yet to be saved at all
  let saved = 0; // how many of those changes the server has
  let sending: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  // One request at a time, until the saved copy has caught up with the screen.
  // A change stays counted as unsaved until the server has accepted it.
  async function send(): Promise<boolean> {
    try {
      while (!closed && saved < changes) {
        onState("saving");
        const upTo = changes;
        if (stored) {
          stored = { ...stored, revision: (await update(stored, latest)).revision };
        } else {
          stored = await create(latest);
          if (!closed) onCreated(stored);
        }
        saved = upTo;
      }
    } catch (error) {
      if (!closed) onState("failed", error instanceof Error ? error.message : "Save failed.");
      return false;
    }
    if (!closed) onState("saved");
    return true;
  }

  // Saves now. Resolves to false if something on screen could not be saved.
  function flush(): Promise<boolean> {
    clearTimeout(timer);
    sending ??= send().finally(() => { sending = null; });
    return sending;
  }

  return {
    get id() { return stored?.id; },
    flush,
    change(next: BatchResult) {
      latest = next;
      changes += 1;
      onState("saving");
      clearTimeout(timer);
      timer = setTimeout(flush, SAVE_DELAY_MS);
    },
    // For a batch that has been replaced or deleted: nothing more is sent or reported.
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
