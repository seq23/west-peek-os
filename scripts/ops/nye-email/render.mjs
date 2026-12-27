#!/usr/bin/env node
// Writes the TEST and the network email to ~/Work/scooter-nye/render/ and takes their pictures at
// 390 and 700 px, light and dark. Sends nothing and reads no live system.
// cd <repo> && node scripts/ops/nye-email/render.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { copyHash, message, testMessage } from "./core.mjs";
import { at, chmodPrivate, readJson } from "./io.mjs";

async function main() {
  chmodPrivate();
  const { address, replyTo, scooter } = readJson("private.json");
  const token = "0".repeat(32); // a picture only; a real send mints one token per address
  mkdirSync(at("render"), { recursive: true, mode: 0o700 });
  const emails = {
    test: testMessage({ to: scooter, token, address, replyTo }),
    network: message({ to: "someone@example.com", first: "Jordan", group: "qc", token, address, replyTo, wave: 1 }),
  };
  const browser = await chromium.launch();
  try {
    for (const [name, m] of Object.entries(emails)) {
      writeFileSync(at(`render/${name}.html`), m.html, { mode: 0o600 });
      writeFileSync(at(`render/${name}.txt`), `From: ${m.from}\nReply-To: ${m.reply_to}\nSubject: ${m.subject}\n\n${m.text}`, { mode: 0o600 });
      for (const width of [390, 700]) {
        for (const colorScheme of ["light", "dark"]) {
          const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme });
          await page.setContent(m.html);
          const wide = await page.evaluate(() => document.documentElement.scrollWidth);
          if (wide > width) console.log(`NOTE: ${name} at ${width} scrolls sideways (${wide})`);
          await page.screenshot({ path: at(`render/${name}-${width}-${colorScheme}.png`), fullPage: true });
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`copy hash ${copyHash(address)}\nsaved ${at("render")}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
