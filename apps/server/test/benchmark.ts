import assert from "node:assert/strict";
import os from "node:os";
import { fixture, pencil } from "./fixture.js";

function summarize(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const p = (q: number) => +sorted[Math.ceil(sorted.length * q) - 1].toFixed(2);
  return { n: values.length, p50: p(.5), p95: p(.95), p99: p(.99) };
}

const app = await fixture();
try {
  console.log({ node: process.version, cpu: os.cpus()[0].model, os: os.platform(),
    database: "PGlite in memory", transport: "loopback ws", workload: "one writer, N-1 receivers" });
  const writes: number[] = [];
  const write = app.store.writeStrokes;
  app.store.writeStrokes = async (id, strokes) => {
    const start = performance.now();
    await write(id, strokes);
    writes.push(performance.now() - start);
  };
  for (const size of [100, 1000, 10000]) {
    const boardId = await app.create();
    await write(boardId, Array.from({ length: size }, (_, i) => pencil(String(i), i)));
    const owner = await app.connect(boardId, "owner");
    await owner.next("welcome");
    owner.send({ type: "collab", boardId, enabled: true });
    await owner.next("collab");
    const start = performance.now();
    const observer = await app.connect(boardId, "observer");
    assert.equal((await observer.next("welcome")).strokes.length, size);
    const joinMs = performance.now() - start;
    const latency: number[] = [];
    writes.length = 0;
    for (let i = 1; i <= 20; i++) {
      const t = performance.now();
      owner.send({ type: "stroke", boardId, stroke: pencil("0", i) });
      const result = await observer.next("stroke");
      latency.push(performance.now() - t);
      assert.deepEqual(result.stroke, pencil("0", i));
    }
    console.log(JSON.stringify({ size, joinMs: +joinMs.toFixed(2), writeMs: summarize(writes),
      commitToPeerMs: summarize(latency) }));
    owner.socket.close();
    observer.socket.close();
  }
  for (const clients of [5, 25, 100]) {
    const { owner, boardId } = await app.openBoard();
    const peers = await Promise.all(Array.from({ length: clients - 1 }, async (_, i) => {
      const peer = await app.connect(boardId, "peer" + i);
      await peer.next("welcome");
      return peer;
    }));
    const latency: number[] = [];
    const start = performance.now();
    for (let i = 0; i < 50; i++) {
      const sent = performance.now();
      owner.send({ type: "stroke", boardId, stroke: pencil(String(i)) });
      const replies = await Promise.all(peers.map(peer => peer.next("stroke")));
      latency.push(performance.now() - sent);
      assert.ok(replies.every(r => r.stroke.id === String(i)));
    }
    const elapsed = performance.now() - start;
    assert.equal((await app.store.readBoard(boardId))?.strokes.length, 50);
    console.log(JSON.stringify({ clients, commits: 50, allPeersMs: summarize(latency),
      commitsPerSecond: +(50000 / elapsed).toFixed(1) }));
    for (const peer of [...peers, owner]) peer.socket.close();
  }
} finally {
  await app.close();
}
