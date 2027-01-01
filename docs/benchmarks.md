# Reproducing the DrawX measurements

Use Node 22 and pnpm 10. From the repository root, install with `pnpm install --frozen-lockfile`, then run the following commands. The test fixture starts a local HTTP and WebSocket server with a fresh in-memory PGlite database. It never imports the Neon connection module.

| Command | What it checks |
| --- | --- |
| `pnpm typecheck` | Server, tests and web application types |
| `pnpm test` | Room access, WebSocket traffic, concurrent edits, geometry, migration and replay |
| `pnpm test:e2e` | Two isolated Chrome sessions using the real Next.js UI, including a forced connection drop |
| `pnpm benchmark` | Storage timings, board joins and delivery to rooms of different sizes |

Install Chrome for the browser test or set `DRAWX_BROWSER=msedge` to use installed Edge. Stop the local Next.js dev server first so it releases the build directory. The browser test creates its own server on an available port.

## Pencil preview payload

The [baseline](https://github.com/armankhan0912/drawx/pull/1) and [incremental preview](https://github.com/armankhan0912/drawx/pull/3) browser tests each send a synthetic 1,000-point horizontal stroke in one browser task. The test counts UTF-8 bytes in outgoing JSON preview frames through Playwright, then checks the persisted point count and the drawing after a guest reloads.

| Implementation | Preview JSON bytes |
| --- | ---: |
| Full prefix on every point | 9,191,131 |
| Initial point and new point batches | 23,089 |

That is a 99.75% reduction in preview payload for this gesture. The calculation excludes WebSocket framing, compression, cursor traffic, the final committed stroke and server fan-out. A real pointer moving across many animation frames will usually emit smaller batches and more metadata. The general improvement comes from sending each point once during preview. The previous strategy sent 500,500 point entries for 1,000 points.

## Persistence

These are single local runs from the baseline and [operation log](https://github.com/armankhan0912/drawx/pull/4) branches. The machine ran Windows, Node 22.13.1 and Chrome 159.0.8154.113 on an Intel i5-12450H. Tests used loopback WebSockets and in-process PGlite 0.6.4. Each seeded object was a one-point stroke. One writer moved the first stroke sequentially. Only the storage call is timed in this table.

| Seed objects | Original median, first 20 writes | Log median, first 20 writes | Log P95, 120 writes | Checkpoint at write 100 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 0.70 ms | 1.25 ms | 1.85 ms | 6.53 ms |
| 1,000 | 2.90 ms | 1.09 ms | 1.32 ms | 8.03 ms |
| 10,000 | 26.66 ms | 0.85 ms | 1.06 ms | 48.30 ms |

The transaction adds work on small boards. Larger boards avoid rewriting the full drawing for ordinary edits. The checkpoint still reconstructs and writes the board in the commit transaction, so that edit can be much slower. With one checkpoint in 120 edits, even P99 can miss the slowest write. The database retains the operation log. See [storage and migration](persistence.md).

## Room delivery

The operation log run also sent 50 sequential edits per room, waiting for the writer's acknowledgement and all other sockets before the next edit. With 100 local connections (one writer and 99 receivers) this took about 219 ms, or 228 commits per second. P95 delivery to all sockets was 5.17 ms. This short test does not measure sustained throughput, 100 simultaneous writers, remote networks or browser paint time. It cannot establish a production latency guarantee.

For a more representative capacity test, run independent load generators against a staging deployment, vary the number of writers, test multi-point drawings and measure P95 and P99 across many checkpoints. Record the database region, network conditions, error rate and final-state agreement.
