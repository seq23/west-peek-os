#!/usr/bin/env node
// The sender. Three modes, nothing else is read from the command line:
//   send.mjs test            the TEST, to the two partners only
//   send.mjs approve <file>  record Scooter's reply to the TEST ({gmailMessageId, repliedAt, from, replyText, sendAfter?})
//   send.mjs wave <1|2|3>    one network wave; every lock in core.mjs has to pass
// cd <repo> && node scripts/vault/vault.mjs run -- node scripts/ops/nye-email/send.mjs <mode>
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Stop, TEST_UNSUB_ADDRESS, checkApproval, checkResend, copyHash, low, runWave, testMessage, testRecipients } from "./core.mjs";
import { at, fileLedger, optOutReader, osLpReader, readJson, resendClient, sleepMs, takeLock, tokenStore, writeJson } from "./io.mjs";

export async function sendTest({ partners, address, replyTo, api, now = () => Date.now() }) {
  const to = testRecipients(partners);
  checkResend(await api.resend());
  const hash = copyHash(address);
  const token = (await api.tokens([TEST_UNSUB_ADDRESS])).get(TEST_UNSUB_ADDRESS);
  const messages = to.map((email) => testMessage({ to: email, token, address, replyTo }));
  const { ids, freePlan } = await api.send(messages, `nye2027/test/${hash.slice(0, 24)}/${new Date(now()).toISOString().slice(0, 13)}`);
  if (freePlan || ids?.length !== 2) throw new Stop("SEND_UNKNOWN", "Resend did not confirm both TEST copies");
  return { copyHash: hash, sentAt: new Date(now()).toISOString(), ids };
}

async function outside(mode) {
  const resend = resendClient();
  const optOuts = await optOutReader();
  return {
    resend: resend.resend,
    suppressions: resend.suppressions,
    events: (ids) => resend.events(ids),
    send: (messages, key) => resend.send(messages, key),
    optOuts,
    osLpAddresses: mode === "wave" ? await osLpReader() : undefined,
    tokens: await tokenStore(),
  };
}

async function main([mode, arg]) {
  const config = () => readJson("private.json");
  if (mode === "approve") {
    if (!arg) throw new Stop("USAGE", "send.mjs approve <file with gmailMessageId, repliedAt, from, replyText>");
    const { address, scooter } = config();
    // Supply the full, unedited plain-text reply, including any quoted history. If he wrote more than
    // "approved", add sendAfter: the ISO time he wants it sent (his reply's own time when he names none).
    const reply = JSON.parse(readFileSync(arg, "utf8"));
    const test = readJson("test.json", null);
    // The hash recorded is the one the TEST showed; if the copy has moved since, checkApproval refuses.
    const approval = { gmailMessageId: reply.gmailMessageId, repliedAt: reply.repliedAt, from: low(reply.from), replyText: reply.replyText, sendAfter: reply.sendAfter, copyHash: test?.copyHash };
    checkApproval({ approval, test, address, scooter });
    writeJson("approval.json", approval);
    return console.log(`approval recorded in ${at("approval.json")}`);
  }
  if (mode !== "test" && !(mode === "wave" && ["1", "2", "3"].includes(arg))) throw new Stop("USAGE", "send.mjs test | approve <file> | wave <1|2|3>");
  const release = takeLock();
  try {
    const { address, replyTo, scooter, partners } = config();
    const api = await outside(mode);
    if (mode === "test") {
      writeJson("test.json", await sendTest({ partners: partners.map(low), address, replyTo, api }));
      return console.log("TEST sent to the two partners. Scooter has to reply approved to it before any wave.");
    }
    const count = await runWave({
      wave: Number(arg),
      audience: readJson("audience.json"),
      address,
      replyTo,
      scooter,
      approval: readJson("approval.json", null),
      test: readJson("test.json", null),
      ledger: fileLedger(),
      api,
      sleep: sleepMs,
      log: (line) => console.log(line),
    });
    console.log(`wave ${arg} done: ${count} sent`);
  } finally {
    release();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
