import { createServer, type IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import {
  applyEdit,
  clientMessageSchema,
  type Peer,
  type ServerMessage,
  type Stroke,
} from "@drawx/protocol";
import type { BoardStore } from "./store.js";

type Member = {
  socket: WebSocket;
  clientId: string;
  name: string;
  color: string;
  pencil?: Extract<Stroke, { kind: "pencil" }>;
  x: number;
  y: number;
};

type Room = {
  id: string;
  ownerId: string | null;
  collab: boolean;
  version: number;
  strokes: Stroke[];
  members: Map<WebSocket, Member>;
  tail: Promise<void>;
};

export function createDrawxServer(store: BoardStore) {
  const { readBoard, setOwner, setCollab, insertBoard } = store;
  const rooms = new Map<string, Room>();
  const loading = new Map<string, Promise<Room | null>>();

  function send(socket: WebSocket, message: ServerMessage) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  function broadcast(room: Room, except: WebSocket | null, message: ServerMessage) {
    let encoded: string | undefined;
    for (const { socket } of room.members.values()) {
      if (socket === except || socket.readyState !== WebSocket.OPEN) continue;
      encoded ??= JSON.stringify(message);
      socket.send(encoded);
    }
  }

  function peersOf(room: Room, except: WebSocket): Peer[] {
    return [...room.members.values()]
      .filter((member) => member.socket !== except)
      .map((member) => ({
        id: member.clientId,
        name: member.name,
        color: member.color,
        x: member.x,
        y: member.y,
      }));
  }

  function enqueue(room: Room, task: () => Promise<void>) {
    const run = room.tail.then(task, task);
    room.tail = run;
    return run;
  }

  function releaseWhenIdle(room: Room) {
    if (room.members.size) return;
    // Keep pending commits visible to reconnecting clients until the write queue drains.
    const tail = room.tail;
    const release = () => {
      if (!room.members.size && room.tail === tail && rooms.get(room.id) === room) rooms.delete(room.id);
    };
    void tail.then(release, release);
  }

  async function loadRoom(boardId: string) {
    const existing = rooms.get(boardId);
    if (existing) return existing;

    const inflight = loading.get(boardId);
    if (inflight) return inflight;

    const promise = readBoard(boardId).then((row) => {
      const again = rooms.get(boardId);
      if (again) return again;
      if (!row) return null;

      const room: Room = {
        id: boardId,
        ownerId: row.ownerId,
        collab: row.collab,
        version: row.version,
        strokes: row.strokes,
        members: new Map(),
        tail: Promise.resolve(),
      };
      rooms.set(boardId, room);
      return room;
    });

    loading.set(boardId, promise);
    try {
      return await promise;
    } finally {
      loading.delete(boardId);
    }
  }

  const server = createServer(async (request, response) => {
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("access-control-allow-methods", "POST, OPTIONS");
    response.setHeader("access-control-allow-headers", "content-type");

    if (request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }

    if (request.method === "POST" && request.url === "/boards") {
      const ownerId = await readOwnerId(request);
      if (!ownerId) {
        response.writeHead(400, { "content-type": "text/plain" });
        response.end("ownerId is required");
        return;
      }
      const id = crypto.randomUUID();
      try {
        await insertBoard(id, ownerId);
      } catch {
        response.writeHead(503);
        response.end("Board storage unavailable");
        return;
      }
      response.writeHead(201, { "content-type": "application/json" });
      response.end(JSON.stringify({ id }));
      return;
    }

    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });

  const sockets = new WebSocketServer({ server, path: "/ws" });

  sockets.on("connection", (socket) => {
    let room: Room | null = null;
    let member: Member | null = null;
    let joining = false;

    socket.on("error", () => socket.terminate());
    socket.on("message", raw => {
      handleMessage(raw).catch(() => {
        send(socket, { type: "error", message: "Could not synchronize. Reload to get the saved board." });
        socket.close(1011);
      });
    });

    async function handleMessage(raw: import("ws").RawData) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const message = clientMessageSchema.safeParse(parsed);
      if (!message.success) return;
      const data = message.data;

      if (data.type === "join") {
        if (room || joining) return;
        joining = true;
        const next = await loadRoom(data.boardId);
        if (!next) {
          send(socket, { type: "error", message: "This board does not exist." });
          socket.close();
          return;
        }

        if (!next.ownerId) {
          const clientId = data.clientId;
          await enqueue(next, async () => {
            if (next.ownerId) return;
            await setOwner(next.id, clientId);
            next.ownerId = clientId;
          });
        }

        if (socket.readyState !== WebSocket.OPEN || (next.ownerId !== data.clientId && !next.collab)) {
          releaseWhenIdle(next);
          send(socket, { type: "error", message: "This board is private." });
          socket.close();
          return;
        }

        for (const current of next.members.values()) {
          if (current.clientId === data.clientId) {
            next.members.delete(current.socket);
            current.socket.close(4001, "Session replaced");
          }
        }

        room = next;
        member = {
          socket,
          clientId: data.clientId,
          name: data.name,
          color: data.color,
          x: 0,
          y: 0,
        };
        room.members.set(socket, member);
        send(socket, {
          type: "welcome",
          version: room.version,
          strokes: room.strokes,
          peers: peersOf(room, socket),
          owner: room.ownerId === member.clientId,
          collab: room.collab,
        });
        // Late joiners need the prefix before subsequent offsets can be applied.
        for (const peer of room.members.values()) {
          if (peer.pencil) send(socket, {
            type: "preview", boardId: room.id, clientId: peer.clientId, stroke: peer.pencil,
          });
        }
        return;
      }

      if (!room || !member || data.boardId !== room.id) return;
      if (room.members.get(socket) !== member) return;
      const active = room;
      const actor = member;

      if (data.type === "stroke" || data.type === "delete" || data.type === "clear") {
        await enqueue(active, async () => {
          if (actor.clientId !== active.ownerId && !active.collab) return;
          const version = await store.commit(active.id, active.version, data);
          active.strokes = applyEdit(active.strokes, data);
          active.version = version;
          for (const peer of active.members.values()) {
            if (data.type === "clear" || peer.pencil?.id === (data.type === "delete" ? data.strokeId : data.stroke.id)) {
              peer.pencil = undefined;
            }
          }
          broadcast(active, socket, { ...data, version });
          if (data.operationId) send(socket, { type: "ack", operationId: data.operationId, version });
        });
        return;
      }

      if (data.type === "collab") {
        if (actor.clientId !== active.ownerId) return;
        const enabled = data.enabled;
        await enqueue(active, async () => {
          if (active.collab === enabled) return;
          await setCollab(active.id, enabled);
          active.collab = enabled;
          const members = [...active.members.values()];
          for (const current of members) {
            if (enabled || current.clientId === active.ownerId) {
              send(current.socket, { type: "collab", enabled });
              continue;
            }
            send(current.socket, { type: "error", message: "This board is private." });
            current.socket.close();
          }
        });
        return;
      }

      if (data.type === "cursor") {
        actor.x = data.x;
        actor.y = data.y;
        broadcast(active, socket, {
          type: "cursor",
          boardId: active.id,
          clientId: actor.clientId,
          name: actor.name,
          color: actor.color,
          x: actor.x,
          y: actor.y,
        });
        return;
      }

      if (data.type === "preview-append") {
        const draft = actor.pencil;
        if (!draft || draft.id !== data.strokeId || draft.points.length !== data.offset) return;
        // Bound the transient copy even if a sender never finishes the gesture.
        if (data.offset + data.points.length > 100_000) return;
        draft.points.push(...data.points);
        broadcast(active, socket, { ...data, clientId: actor.clientId });
        return;
      }

      actor.pencil = data.stroke?.kind === "pencil" && data.stroke.points.length <= 100_000
        ? data.stroke : undefined;
      broadcast(active, socket, {
        type: "preview",
        boardId: active.id,
        clientId: actor.clientId,
        stroke: data.stroke,
      });
    }

    socket.on("close", () => {
      if (!room || !member) return;
      if (room.members.get(socket) !== member) return;
      room.members.delete(socket);
      broadcast(room, null, { type: "cursor-left", clientId: member.clientId });
      releaseWhenIdle(room);
    });
  });

  return server;
}

async function readOwnerId(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (Buffer.concat(chunks).length > 1000) return null;
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { ownerId?: unknown };
    if (typeof body.ownerId !== "string") return null;
    const ownerId = body.ownerId.trim();
    if (ownerId.length < 1 || ownerId.length > 80) return null;
    return ownerId;
  } catch {
    return null;
  }
}
