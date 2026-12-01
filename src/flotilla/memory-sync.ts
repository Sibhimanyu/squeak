// Publishes a shared Pond's Memory as the one `memory` document (spec 10.1c). The Owner's Mac writes it, from the entries only
// `PondNotebook` hands out; Members and the web read it. Must not read the store, and must not write for a Pond it does not own.
import type { PondNotebook } from "../native/pond-notebook.js";
import { memoryDocOf, MEMORY_DOC_ID, readMemoryDoc, type MemoryDoc } from "../shared/memory-document.js";
import type { RoomPort } from "./room-sync.js";

/** The Memory as Members read it: the Owner's own document, or null (nothing shared, off, or a document that is not the Owner's). */
export async function readSharedMemory(port: Pick<RoomPort, "list" | "ownerId">): Promise<MemoryDoc | null> {
  for (const d of await port.list("memory")) {
    if (d.id !== MEMORY_DOC_ID || d.device !== port.ownerId) continue;
    const doc = readMemoryDoc(d.value);
    if (doc) return doc;
  }
  return null;
}

export interface MemoryPublisherOptions {
  notebook: Pick<PondNotebook, "memory">;
  /** The one switch (`shareMemory`): off writes nothing and takes a copy already in the cloud away. */
  enabled: () => boolean;
}

export class MemoryPublisher {
  /** Per pond: the JSON the cloud holds for the document ("" when it holds none); absent until first compared. */
  private readonly held = new Map<string, string>();

  constructor(private readonly o: MemoryPublisherOptions) {}

  /** Forget what the cloud holds for a pond, so the next publish compares afresh (a refresh, a wipe). */
  forget(pondId: string): void {
    this.held.delete(pondId);
  }

  /** Writes the Memory when it differs from what the cloud holds; an empty one (or sharing off) removes the document. */
  async publish(pondId: string, port: RoomPort, projectId: string): Promise<void> {
    if (port.role !== "owner") return;
    const want = this.o.enabled() ? memoryDocOf(this.o.notebook.memory(projectId)) : null;
    const json = want && want.entries.length > 0 ? JSON.stringify(want) : "";
    let have = this.held.get(pondId);
    if (have === undefined) {
      have = "";
      for (const d of await port.list("memory")) {
        if (d.id !== MEMORY_DOC_ID || d.device !== port.ownerId) continue;
        const read = readMemoryDoc(d.value);
        if (read) have = JSON.stringify(read);
      }
    }
    if (have === json) {
      this.held.set(pondId, json);
      return;
    }
    if (json) await port.put("memory", MEMORY_DOC_ID, want);
    else await port.remove("memory", MEMORY_DOC_ID);
    this.held.set(pondId, json);
  }
}
