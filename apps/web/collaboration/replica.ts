import { applyEdit, type BoardEdit, type ServerMessage, type Stroke } from "@drawx/protocol";

type Commit = Extract<ServerMessage, { type: BoardEdit["type"] | "ack" }>;

// Acks and other users' edits arrive on one ordered WebSocket. A missed version
// needs a fresh welcome snapshot, since a partial log cannot reconstruct a board.
export class BoardReplica {
  private pending = new Map<string, BoardEdit>();

  constructor(private confirmed: Stroke[], private version: number) {}

  get hasPending() {
    return this.pending.size > 0;
  }

  submit(edit: BoardEdit) {
    const operationId = crypto.randomUUID();
    const pending = { ...edit, operationId };
    this.pending.set(operationId, pending);
    return pending;
  }

  receive(message: Commit): Stroke[] | null {
    if (message.version !== this.version + 1) return null;
    const edit = message.type === "ack" ? this.pending.get(message.operationId) : message;
    if (!edit) return null;
    if (message.type === "ack") this.pending.delete(message.operationId);
    this.version = message.version;
    this.confirmed = applyEdit(this.confirmed, edit);
    let visible = this.confirmed;
    for (const local of this.pending.values()) visible = applyEdit(visible, local);
    return visible;
  }
}
