import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Page } from "playwright-core";
import { fixture } from "./fixture.js";

async function pixel(page: Page, x: number, y: number, drawn: boolean) {
  await page.waitForFunction(({ x, y, drawn }) => {
    const canvas = document.querySelector("canvas")!;
    const scale = canvas.width / canvas.clientWidth;
    const red = canvas.getContext("2d")!.getImageData(x * scale, y * scale, 1, 1).data[0];
    return (red > 100) === drawn;
  }, { x, y, drawn }, { timeout: 5000 });
}

async function line(page: Page, tool: string, x: number, y: number) {
  await page.getByRole("button", { name: tool, exact: true }).click();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 100, y + 60, { steps: 8 });
  await page.mouse.up();
}

test("two browsers draw, move, erase, undo, redo, reload and end collaboration", { timeout: 120000 }, async t => {
  const app = await fixture();

  const web = fork(new URL("../../web/test-server.mjs", import.meta.url), {
    cwd: new URL("../../web/", import.meta.url), execArgv: [],
    env: { ...process.env, NEXT_PUBLIC_WS_URL: app.ws, NEXT_PUBLIC_API_URL: app.http,
      NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "development" },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  t.after(async () => {
    await browser?.close();
    web.kill();
    await app.close();
  });
  const [url] = await Promise.race([
    once(web, "message"), once(web, "exit").then(() => { throw new Error("Web server exited"); }),
  ]);
  browser = await chromium.launch({ channel: process.env.DRAWX_BROWSER ?? "chrome" });

  const owner = await browser.newPage({ viewport: { width: 1700, height: 900 } });
  const guest = await browser.newPage({ viewport: { width: 1700, height: 900 } });
  const errors: string[] = [];
  for (const page of [owner, guest]) page.on("pageerror", error => errors.push(error.message));
  let previewBytes = 0;
  let countPreviews = false;
  owner.on("websocket", socket => {
    if (socket.url() === app.ws) socket.on("framesent", ({ payload }) => {
      if (countPreviews && JSON.parse(payload.toString()).type.startsWith("preview")) {
        previewBytes += Buffer.byteLength(payload);
      }
    });
  });
  owner.setDefaultTimeout(8000);
  guest.setDefaultTimeout(8000);
  await owner.goto(url);
  await owner.getByRole("button", { name: "New board" }).click();
  await owner.getByText("Live collaboration", { exact: true }).click();
  await owner.getByText("Stop session").waitFor();
  const boardId = owner.url().split("/").pop()!;
  await guest.goto(owner.url());
  await guest.getByText("Live", { exact: true }).waitFor();
  await line(owner, "Rectangle", 200, 200);
  await pixel(guest, 240, 200, true);
  assert.equal(await guest.getByRole("button", { name: "Undo", exact: true }).isDisabled(), true);
  await line(owner, "Select", 240, 200);
  await pixel(guest, 375, 260, true);
  await pixel(guest, 240, 200, false);
  await owner.getByRole("button", { name: "Undo", exact: true }).click();
  await pixel(guest, 240, 200, true);
  await pixel(guest, 375, 260, false);
  await owner.getByRole("button", { name: "Redo", exact: true }).click();
  await pixel(guest, 375, 260, true);
  await owner.getByRole("button", { name: "Eraser" }).click();
  await owner.mouse.click(340, 260);
  await pixel(guest, 375, 260, false);
  await owner.getByRole("button", { name: "Undo", exact: true }).click();
  await pixel(guest, 375, 260, true);
  await owner.getByRole("button", { name: "Redo", exact: true }).click();
  await pixel(guest, 375, 260, false);
  for (const [i, tool] of ["Line", "Arrow", "Diamond", "Ellipse"].entries()) {
    await line(owner, tool, 300 + i * 150, 400);
  }
  await owner.getByRole("button", { name: "Text", exact: true }).click();
  await owner.mouse.click(700, 650);
  await owner.getByLabel("Board text").fill("DrawX");
  await owner.keyboard.press("Enter");
  await owner.getByRole("button", { name: "Pencil" }).click();
  countPreviews = true;
  const start = performance.now();
  await owner.evaluate(() => {
    const canvas = document.querySelector("canvas")!;
    for (let i = 0; i <= 1000; i++) {
      const type = i === 0 ? "pointerdown" : i === 1000 ? "pointerup" : "pointermove";
      canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0,
        clientX: 100 + Math.min(i, 999), clientY: 550, buttons: type === "pointerup" ? 0 : 1 }));
    }
  });
  for (let i = 0; i < 200 && (await app.store.readBoard(boardId))?.strokes.length !== 6; i++) await delay(50);
  const saved = (await app.store.readBoard(boardId))!.strokes;
  assert.deepEqual(saved.map(s => s.kind), ["line", "arrow", "diamond", "ellipse", "text", "pencil"]);
  const last = saved.at(-1)!;
  assert.ok(last.kind === "pencil" && last.points.length === 1000);
  console.log("1000 synthetic points through persistence (ms)", Math.round(performance.now() - start));
  await pixel(guest, 800, 550, true);
  assert.ok(previewBytes > 18000 && previewBytes < 50000, "bounded preview bytes for 1000 points");
  console.log({ previewBytes, browser: browser.version() });
  await guest.reload();
  await guest.getByText("Live", { exact: true }).waitFor();
  await pixel(guest, 800, 550, true);
  assert.equal(await guest.getByRole("button", { name: "Undo", exact: true }).isDisabled(), true);
  app.dropConnections();
  await Promise.all([owner, guest].map(page => page.getByText("Reconnecting", { exact: true }).waitFor()));
  await Promise.all([owner, guest].map(page => page.getByText("Live", { exact: true }).waitFor()));
  await pixel(guest, 800, 550, true);
  await line(guest, "Rectangle", 200, 730);
  await pixel(owner, 240, 730, true);
  await owner.getByText("Stop session").click();
  await guest.getByText("This board is private.").waitFor();
  assert.deepEqual(errors, []);
});
