#!/usr/bin/env node
/**
 * SEND THE DEVELOPER'S EXACT EMAIL TO THE PARTNER A JOB IS FOR (ANY KIND SINCE 20 NOV 2026), AS ITS EMPLOYEE, ON THE JOB'S THREAD
 * (14 Nov 2026). Calls `POST /api/work-cards/<id>/developer-email` as the Mac's own identity
 * (src/worker/services/developerDirection.ts). The file is "Subject: …" (other header lines ignored), a blank
 * line, then the body sent exactly. By default the Worker sends to the partner who asked and nobody else.
 *
 * 9 Dec 2026: --to and --cc name a partner ("Scooter", "requester" for whoever asked, or an address), on or off
 * the card's thread (her ruling 9 Dec 2026: when she asks, just send); --thread inm_… answers that message filed on the card, in his own thread; --attach adds a file, or
 * every file in a folder (not its subfolders or dot files; an empty folder is a stop). With --thread the file may skip the
 * "Subject:" line and be all body: the reply then goes under "Re: <his subject>", so his mail client keeps one conversation.
 *
 *   npm run -s vault:run -- node scripts/ops/developer-email.mjs wc_… --file <path> [--to Scooter] [--cc requester] [--thread inm_…] [--attach <folder>]
 *
 * Exit 0 with a one-line JSON result; exit 1 with the refusal.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const BASE_URL = process.env.WP_OS_BASE_URL ?? "https://os.joinwestpeek.com";
const USAGE = "usage: node scripts/ops/developer-email.mjs <wc_…> --file <path> [--to <who>] [--cc <who>]… [--thread <inm_…>] [--attach <file|folder>]…";
function stop(msg) {
  console.error(msg);
  console.error(USAGE);
  process.exit(1);
}
const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic", ".pdf": "application/pdf", ".csv": "text/csv", ".txt": "text/plain", ".mp4": "video/mp4", ".mov": "video/quicktime", ".zip": "application/zip", ".svg": "image/svg+xml" };

/** The files one --attach names: the file itself, or each plain file directly in the folder, by name. */
export function attachmentPaths(path) {
  if (!statSync(path).isDirectory()) return [path];
  const files = readdirSync(path)
    .filter((n) => !n.startsWith("."))
    .sort()
    .map((n) => join(path, n))
    .filter((p) => statSync(p).isFile());
  // A folder that gives nothing is a stop, never an email quietly sent without the files it was meant to carry.
  if (files.length === 0) throw new Error(`--attach ${path}: the folder has no files to send`);
  return files;
}

/** The JSON body for the Worker, from the parsed flags and the email file's text. Pure apart from reading the files. */
export function developerEmailBody(raw, flags) {
  const text0 = raw.replace(/\r\n/g, "\n");
  // With --thread, a file that does not start with "Subject:" is all body: the Worker answers under "Re: <his subject>".
  const headed = /^Subject:/i.test(text0) || !flags.thread;
  const split = headed ? text0.indexOf("\n\n") : -2;
  if (headed && split < 0) throw new Error("the file needs header lines, a blank line, then the body");
  const subject = headed ? (/^Subject:\s*(.+)$/im.exec(text0.slice(0, split)) ?? [])[1]?.trim() : undefined;
  const text = text0.slice(split + 2).trim();
  if ((headed && !subject) || !text) throw new Error(flags.thread ? "the file needs a body (and a Subject: line, or none to answer under his subject)" : "the file needs a Subject: line and a body");
  const files = (flags.attach ?? []).flatMap(attachmentPaths);
  return {
    ...(subject ? { subject } : {}),
    text,
    ...(flags.to ? { to: flags.to } : {}),
    ...(flags.cc?.length ? { cc: flags.cc } : {}),
    ...(flags.thread ? { thread: flags.thread } : {}),
    ...(files.length
      ? { attachments: files.map((p) => ({ filename: basename(p), content: readFileSync(p).toString("base64"), contentType: TYPES[extname(p).toLowerCase()] ?? "application/octet-stream" })) }
      : {}),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, options: { file: { type: "string" }, to: { type: "string" }, cc: { type: "string", multiple: true }, thread: { type: "string" }, attach: { type: "string", multiple: true } } });
  } catch (err) {
    stop(err.message);
  }
  const [cardId] = parsed.positionals;
  if (!cardId || !/^wc_[\w-]+$/.test(cardId)) stop("the first argument must be the work card id (wc_…)");
  if (!parsed.values.file) stop("--file is required");
  let body;
  try {
    body = developerEmailBody(readFileSync(parsed.values.file, "utf8"), parsed.values);
  } catch (err) {
    stop(err.message);
  }
  const id = process.env.WP_OS_MAC_ACCESS_CLIENT_ID;
  const secret = process.env.WP_OS_MAC_ACCESS_CLIENT_SECRET;
  if (!id || !secret) stop("WP_OS_MAC_ACCESS_CLIENT_ID / WP_OS_MAC_ACCESS_CLIENT_SECRET are not in the environment — run through `npm run -s vault:run -- node …`");
  const res = await fetch(`${BASE_URL}/api/work-cards/${cardId}/developer-email`, {
    method: "POST",
    headers: { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const out = await res.text();
  if (!res.ok) {
    console.error(`REFUSED (${res.status}): ${out.slice(0, 600)}`);
    process.exit(1);
  }
  console.log(out.slice(0, 600));
}
