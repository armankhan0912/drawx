// Isolated dev process for the browser tests. Both endpoints point to the disposable fixture.
import { createServer } from "node:http";
import next from "next";

process.on("disconnect", () => process.exit(0));
const app = next({ dev: true, hostname: "127.0.0.1" });
await app.prepare();
const server = createServer(app.getRequestHandler());
server.listen(0, "127.0.0.1", () => process.send("http://127.0.0.1:" + server.address().port));
