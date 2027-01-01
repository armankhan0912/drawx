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
  const commit = app.store.commit;
  app.store.commit = async (id, expectedVersion, edit) => {
    const start = performance.now();
    const version = await commit(id, expectedVersion, edit);
    writes.push(performance.now() - start);
    return version;
  };
  for (const size of [100, 1000, 10000]) {
    const boardId = await app.create();
    await app.store.writeStrokes(boardId, Array.from({ length: size }, (_, i) => pencil(String(i), i)));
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
    for (let i = 1; i <= 120; i++) {
      const operationId = crypto.randomUUID();
      const t = performance.now();
      owner.send({ type: "stroke", boardId, operationId, stroke: pencil("0", i) });
      const [result, ack] = await Promise.all([observer.next("stroke"), owner.next("ack")]);
      latency.push(performance.now() - t);
      assert.equal(ack.operationId, operationId);
      assert.equal(ack.version, i);
      assert.equal(result.version, i);
      assert.deepEqual(result.stroke, pencil("0", i));
    }
    const restored = await app.store.readBoard(boardId);
    assert.equal(restored?.version, 120);
    assert.equal(restored.snapshotVersion, 100);
    assert.deepEqual(restored.strokes[0], pencil("0", 120));
    console.log(JSON.stringify({ size, joinMs: +joinMs.toFixed(2),
      first20WriteMs: summarize(writes.slice(0, 20)), writeMs: summarize(writes),
      snapshotWriteMs: +writes[restored.snapshotVersion - 1].toFixed(2), sendToAckAndPeerMs: summarize(latency) }));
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
      const operationId = crypto.randomUUID();
      owner.send({ type: "stroke", boardId, operationId, stroke: pencil(String(i)) });
      const [ack, replies] = await Promise.all([owner.next("ack"), Promise.all(peers.map(peer => peer.next("stroke")))]);
      latency.push(performance.now() - sent);
      assert.equal(ack.operationId, operationId);
      assert.ok(replies.every(r => r.stroke.id === String(i) && r.version === i + 1));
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
