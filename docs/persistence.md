# Saving a DrawX board

Each board has a monotonically increasing version. Its current drawing consists of the last checkpoint in `boards.strokes` and the edits in `board_operations` after that checkpoint, up to and including `boards.version`. When a room opens, the server reads that range in version order and replays the shared edit reducer. It rejects gaps to avoid serving an incomplete drawing.

For example, a board at version 245 with a snapshot at version 200 needs 45 edits to recover. A concurrent write at version 246 falls outside the requested range.

## Committing one edit

1. A transaction advances the board version only if the stored version matches the room's expected version. Two writers starting at the same version cannot both succeed.
2. The transaction appends the stroke, deletion or clear action. PostgreSQL enforces unique versions and unique non-null operation IDs within a board. Reusing an operation ID fails the transaction and rolls back its version increment. Older messages without IDs lack this duplicate check.
3. Once the gap reaches 100 edits, the transaction reconstructs the drawing and updates the checkpoint. This keeps the ordinary recovery tail below 100 edits. Checkpoint commits can take substantially longer than ordinary commits.
4. After the transaction succeeds, the room applies the edit in memory and broadcasts it. Cursors and previews never enter the operation log.

## Upgrading an existing database

Back up the database and stop the old server before starting the new version. Startup adds two columns and the operation table. Existing drawings become version-zero checkpoints without a bulk rewrite. Existing ownership and sharing settings are preserved.

An old server reads only `boards.strokes` and cannot see newer edits in the log. Avoid mixed versions. To roll back after new edits, stop writes and materialize the current drawing for every board into a separate database compatible with the previous server before switching back. Restoring only the original backup would discard newer edits.

The log currently retains all entries, including deleted content. Clearing a board changes the current drawing but leaves earlier operations in the database. Checkpoints overwrite the previous checkpoint. Legacy drawings may therefore lack an original snapshot for historical playback. Plan retention and version history separately.

## Verification

Run `pnpm test` for migration, snapshot, stale writer, duplicate and corruption cases. Run `pnpm benchmark` for sequential WebSocket edits on boards with 100, 1,000 and 10,000 one-point strokes. The 120-write sample includes one checkpoint, reported separately because a single slow write can fall outside P99. A second workload sends 50 edits from one writer to rooms with 5, 25 and 100 total connections. These tests use local PGlite and loopback sockets, so they exclude hosted database latency and browser rendering.
