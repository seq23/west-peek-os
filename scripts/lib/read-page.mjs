#!/usr/bin/env node
/**
 * A PUBLIC PAGE, READ THE WAY A PERSON SEES IT (27 Dec 2026). A demo drawn by script comes back empty from curl, and a
 * plan went ahead without reading it. This opens the link in a headless browser, prints what is on the screen, walks
 * the steps it is told to, and prints each one.
 *
 *   node scripts/lib/read-page.mjs <https url> [--click "Next"] [--click "Step 2"] …
 *   node scripts/lib/read-page.mjs --self-test
 *
 * It only looks. Public https pages only (never a private or local address; nothing is read where a redirect lands on one), a fresh profile with nobody signed in, no
 * download, and every request that could change something (anything but GET, a socket) is stopped and counted.
 * Exit 0: every step was read. 2: the link was refused. 3: nothing to read, a step was not found, or no browser.
 */
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { isPublicVenueUrl } from "../chiefs/browser.mjs";

const TEXT_MAX = 30_000;
const STEP_MS = 10_000;

/** Google Chrome when Playwright's own browser is not installed for this version; a named stop when there is neither. */
async function openBrowser() {
  const { chromium } = await import("@playwright/test");
  try {
    return await chromium.launch();
  } catch {
    return chromium.launch({ channel: "chrome" });
  }
}

/** The words on the screen, frames included, and what can be clicked. */
async function screen(page, allowed) {
  // A redirect is followed without asking the route again, so what ARRIVED is checked too: nothing is read from a frame
  // that ended up anywhere the first address could not have been.
  const readable = (address) => address === "about:blank" || address === "about:srcdoc" || allowed(address);
  if (!readable(page.url())) return { text: "", buttons: [] };
  const texts = [];
  for (const frame of page.frames().filter((f) => readable(f.url()))) texts.push(await frame.evaluate(() => document.body?.innerText ?? "").catch(() => ""));
  const buttons = await page.locator("button:visible, [role=button]:visible, [role=tab]:visible, a:visible, input[type=submit]:visible")
    .evaluateAll((all) => all.map((el) => (el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()).filter(Boolean)).catch(() => []);
  const text = texts.map((t) => t.trim()).filter(Boolean).join("\n\n");
  return { text: text.slice(0, TEXT_MAX), cut: text.length > TEXT_MAX, buttons: [...new Set(buttons)].slice(0, 60) };
}

/** Waits until the words stop changing, so a page that draws itself late is read after it has. */
async function settled(page, allowed) {
  await page.waitForLoadState("networkidle", { timeout: STEP_MS }).catch(() => undefined);
  let last = null;
  for (let i = 0; i < 10; i += 1) {
    const now = await screen(page, allowed);
    if (now.text && now.text === last?.text) return now;
    last = now;
    await page.waitForTimeout(300);
  }
  return last;
}

export async function readPage(url, clicks = [], { open = openBrowser, allowed = (u) => isPublicVenueUrl(u) !== null } = {}) {
  const address = String(url).replace(/^http:\/\/(?!127\.0\.0\.1)/i, "https://");
  if (!allowed(address)) return { ok: false, code: "NOT_A_PUBLIC_PAGE", steps: [], stopped: 0 };
  let browser;
  try {
    browser = await open();
  } catch (error) {
    return { ok: false, code: "NO_BROWSER", detail: String(error?.message ?? error).split("\n")[0], steps: [], stopped: 0 };
  }
  const steps = [];
  let stopped = 0;
  try {
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
    await context.route("**/*", (route) => {
      const request = route.request();
      if (request.method() === "GET" && (/^(?:data|blob):/.test(request.url()) || allowed(request.url()))) return route.continue();
      stopped += 1;
      return route.abort();
    });
    await context.routeWebSocket(/.*/, (socket) => { stopped += 1; return socket.close(); });
    const page = await context.newPage();
    const answer = await page.goto(address, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (!allowed(page.url())) return { ok: false, code: "NOT_A_PUBLIC_PAGE", steps, stopped };
    if (answer && !answer.ok()) return { ok: false, code: "PAGE_NOT_OPENED", detail: `it answered ${answer.status()}`, steps, stopped };
    steps.push({ step: "opened", ...(await settled(page, allowed)) });
    for (const name of clicks) {
      const named = [page.getByRole("button", { name }), page.getByRole("link", { name }), page.getByRole("tab", { name }), page.getByText(name)];
      let hit = null;
      for (const one of named) if (!hit && (await one.first().isVisible().catch(() => false))) hit = one.first();
      if (!hit) return { ok: false, code: "STEP_NOT_FOUND", detail: name, steps, stopped };
      try {
        await hit.click({ timeout: STEP_MS });
      } catch (error) {
        return { ok: false, code: "STEP_NOT_CLICKED", detail: `${name}: ${String(error?.message ?? error).split("\n")[0]}`, steps, stopped };
      }
      steps.push({ step: `clicked "${name}"`, ...(await settled(page, allowed)) });
    }
    if (steps.some((s) => !s.text)) return { ok: false, code: "NOTHING_TO_READ", steps, stopped };
    return { ok: true, steps, stopped };
  } catch (error) {
    return { ok: false, code: "PAGE_NOT_OPENED", detail: String(error?.message ?? error).split("\n")[0], steps, stopped };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export function report(url, out) {
  const lines = [`PAGE: ${url}`];
  for (const s of out.steps) lines.push("", `== ${s.step} ==`, s.text || "(no words on the screen)", ...(s.cut ? [`(cut at ${TEXT_MAX} characters)`] : []), ...(s.buttons.length ? [`CAN CLICK: ${s.buttons.join(" | ")}`] : []));
  if (out.stopped) lines.push("", `${out.stopped} request(s) that could change something or leave the public web were stopped.`);
  lines.push("", out.ok ? `READ ${out.steps.length} STEP(S)` : `NOT READ [${out.code}]${out.detail ? ` ${out.detail}` : ""}. Say so in the plan: never plan as if this page was read.`);
  return lines.join("\n");
}

/** A page with no words in its HTML: script writes them, two steps deep, and tries to save something on the way. */
const DRAWN = `<!doctype html><div id="app"></div><script>setTimeout(() => {
  const app = document.getElementById("app");
  app.innerHTML = "<h1>Intake demo</h1><p>First choose your stage.</p><button>Next</button>";
  app.querySelector("button").onclick = () => { fetch("/save", { method: "POST" }).catch(() => {}); app.innerHTML = "<p>Then upload the deck.</p>"; };
}, 200)</script>`;

async function selfTest() {
  let saved = 0;
  // Another address the reader was never allowed: the page frames a link that hops there.
  const private_ = createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end("<!doctype html><p>PRIVATE WORDS</p>"); });
  await new Promise((done) => private_.listen(0, "127.0.0.1", done));
  const server = createServer((req, res) => {
    if (req.method !== "GET") saved += 1;
    if (req.url === "/hop") { res.writeHead(302, { location: `http://127.0.0.1:${private_.address().port}/` }); return res.end(); }
    if (req.url === "/framed") { res.setHeader("content-type", "text/html"); return res.end(`<!doctype html><p>Public words.</p><iframe src="/hop"></iframe>`); }
    res.setHeader("content-type", "text/html");
    res.end(req.url === "/empty" ? "<!doctype html><div></div>" : DRAWN);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const site = `http://127.0.0.1:${server.address().port}`;
  const local = { allowed: (u) => u.startsWith(`${site}/`) };
  const plain = (await (await fetch(`${site}/`)).text()).replace(/<script>[\s\S]*<\/script>/, "").replace(/<[^>]+>/g, "").trim();
  const [framed, walked, lost, empty, refused] = await Promise.all([readPage(`${site}/framed`, [], local), readPage(`${site}/`, ["Next"], local), readPage(`${site}/`, ["Pay now"], local), readPage(`${site}/empty`, [], local), readPage(`${site}/`)]);
  server.close();
  private_.close();
  const cases = [
    ["a plain fetch of the demo has no words in it", plain === ""],
    ["the browser reads what script drew", walked.steps[0]?.text.includes("First choose your stage.") === true && walked.steps[0].buttons.includes("Next")],
    ["it walks to the next step and reads that", walked.ok && walked.steps[1]?.text.includes("Then upload the deck.") === true],
    ["a request that would save something never leaves", saved === 0 && walked.stopped === 1],
    ["a step that is not there is said, never passed over", lost.code === "STEP_NOT_FOUND" && /NOT READ \[STEP_NOT_FOUND\] Pay now/.test(report("x", lost))],
    ["an empty page is said to be unread", empty.code === "NOTHING_TO_READ"],
    ["a local address is refused outside this test", refused.code === "NOT_A_PUBLIC_PAGE"],
    ["a frame that redirects somewhere it may not go is not read", framed.steps[0]?.text.includes("Public words.") === true && !framed.steps[0].text.includes("PRIVATE WORDS")],
  ];
  const failed = cases.filter(([, ok]) => !ok);
  for (const [name, ok] of cases) console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (failed.length) console.log(JSON.stringify({ framed, walked, lost, empty, refused }).slice(0, 1500));
  console.log(failed.length ? `READ-PAGE SELF-TEST FAILED: ${failed.length} of ${cases.length}` : `READ-PAGE SELF-TEST PASSED: ${cases.length} cases`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "--self-test") process.exit(await selfTest());
  const clicks = args.flatMap((a, i) => (args[i - 1] === "--click" ? [a] : []));
  const url = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--click");
  if (!url) { console.log('Usage: node read-page.mjs <https url> [--click "Next"] …'); process.exit(2); }
  const out = await readPage(url, clicks);
  console.log(report(url, out));
  process.exit(out.ok ? 0 : out.code === "NOT_A_PUBLIC_PAGE" ? 2 : 3);
}
