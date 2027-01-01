import { db } from "./db.js";
import { createDrawxServer } from "./server.js";
import { createBoardStore } from "./store.js";

const port = Number(process.env.PORT ?? 4000);
const store = createBoardStore(db);
await store.ensureBoardsTable();

createDrawxServer(store).listen(port, () => {
  console.log(`socket listening on ws://localhost:${port}/ws`);
});
