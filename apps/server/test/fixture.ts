import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { WebSocket } from "ws";
import { serverMessageSchema, type ClientMessage, type ServerMessage } from "@drawx/protocol";
import { createBoardStore } from "../src/store.js";
import { createDrawxServer } from "../src/server.js";

// No production credentials, shared ports, or persistent files.
export async function fixture() {
  const pg = new PGlite();
  const store = createBoardStore(drizzle(pg));
  await store.ensureBoardsTable();
  const server = createDrawxServer(store);
  const transports = new Set<import("node:stream").Duplex>();
  server.on("upgrade", (_, socket) => {
    transports.add(socket);
    socket.once("close", () => transports.delete(socket));
  });
  function dropConnections() {
    for (const transport of transports) transport.destroy();
  }

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const http = "http://" + host;
  const ws = "ws://" + host + "/ws";
  const sockets = new Set<WebSocket>();

  async function create(ownerId = "owner") {
    const response = await fetch(http + "/boards", {
      method: "POST",
      body: JSON.stringify({ ownerId }),
    });
    assert.equal(response.status, 201);
    return ((await response.json()) as { id: string }).id;
  }

  async function connect(boardId: string, clientId: string) {
    const socket = new WebSocket(ws);
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    const inbox: ServerMessage[] = [];
    let notify: (() => void) | undefined;
    socket.on("message", raw => {
      inbox.push(serverMessageSchema.parse(JSON.parse(raw.toString())));
      notify?.();
    });
    await once(socket, "open");
    function send(message: ClientMessage) {
      socket.send(JSON.stringify(message));
    }
    async function next<T extends ServerMessage["type"]>(type: T, timeout = 5000) {
      if (!inbox.length) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(clientId + " timed out waiting for " + type)), timeout);
          notify = () => { clearTimeout(timer); notify = undefined; resolve(); };
        });
      }
      const message = inbox.shift()!;
      assert.equal(message.type, type);
      return message as Extract<ServerMessage, { type: T }>;
    }
    send({ type: "join", boardId, clientId, name: clientId, color: "#ff0000" });
    return { socket, send, next, inbox };
  }

  async function openBoard() {
    const boardId = await create();
    const owner = await connect(boardId, "owner");
    const welcome = await owner.next("welcome");
    assert.equal(welcome.owner, true);
    assert.equal(welcome.collab, false);
    owner.send({ type: "collab", boardId, enabled: true });
    await owner.next("collab");
    return { owner, boardId };
  }

  async function close() {
    for (const socket of sockets) socket.terminate();
    dropConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pg.close();
  }

  return { create, connect, openBoard, store, http, ws, dropConnections, close };
}

export function pencil(id: string, x = 0) {
  return { id, kind: "pencil" as const, points: [{ x, y: 5 }], color: "#ff0000", width: 3 };
}
