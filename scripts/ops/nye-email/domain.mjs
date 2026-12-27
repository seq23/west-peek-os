#!/usr/bin/env node
// Adds news.joinwestpeek.com to Resend and its records to Cloudflare. Without --apply it only reads.
// cd <repo> && node scripts/vault/vault.mjs run -- node scripts/ops/nye-email/domain.mjs [--apply]
import { SEND_DOMAIN, Stop, planDns } from "./core.mjs";
import { http, need, resendClient, sleepMs } from "./io.mjs";

const apply = process.argv.includes("--apply");
const TRACKING = "links";
const resend = resendClient();
const cf = async (path, init = {}) =>
  (await http(`https://api.cloudflare.com/client/v4${path}`, { ...init, headers: { authorization: `Bearer ${need("CLOUDFLARE_ZONES_TOKEN")}`, "content-type": "application/json" } })).body.result;

async function main() {
  const zone = (await cf("/zones?name=joinwestpeek.com"))[0];
  if (!zone) throw new Stop("DNS", "the joinwestpeek.com zone was not read");
  const records = () => cf(`/zones/${zone.id}/dns_records?per_page=5000`);
  const before = await records();

  let domain = (await resend.call("/domains")).data.find((d) => d.name === SEND_DOMAIN);
  if (!domain) {
    console.log(`Resend: ${SEND_DOMAIN} is not added yet`);
    if (!apply) return console.log(`Dry run: ${before.length} records read in the zone, nothing written. Add --apply.`);
    domain = await resend.call("/domains", {
      method: "POST",
      body: JSON.stringify({ name: SEND_DOMAIN, region: "us-east-1", open_tracking: true, click_tracking: true, tracking_subdomain: TRACKING }),
    });
  }
  const detail = await resend.call(`/domains/${domain.id}`);
  const { create, keep } = planDns(detail.records, before);
  console.log(`DNS: ${keep.length} already there, ${create.length} to create`);
  for (const r of create) console.log(`  create ${r.type} ${r.name}`);
  if (!apply) return console.log("Dry run: nothing written. Add --apply.");
  for (const r of create) await cf(`/zones/${zone.id}/dns_records`, { method: "POST", body: JSON.stringify({ ...r, ttl: 1, proxied: false }) });

  const after = await records();
  const untouched = before.every((b) => after.some((a) => a.id === b.id && a.content === b.content && a.name === b.name && a.type === b.type));
  if (!untouched) throw new Stop("DNS", "a record that existed before reads differently now; look before doing anything else");
  console.log(`DNS: all ${before.length} earlier records unchanged, ${after.length - before.length} added`);

  await resend.call(`/domains/${domain.id}/verify`, { method: "POST" });
  for (let attempt = 1; attempt <= 40; attempt++) {
    const now = await resend.call(`/domains/${domain.id}`);
    const waiting = now.records.filter((r) => r.status !== "verified").map((r) => r.record);
    console.log(`Resend: ${now.status}${waiting.length ? `, waiting on ${waiting.join(", ")}` : ""}`);
    if (now.status === "verified" && !waiting.length) {
      return console.log(`tracking: open ${now.open_tracking}, click ${now.click_tracking}, on ${now.tracking_subdomain}.${SEND_DOMAIN}`);
    }
    if (now.status === "failed") await resend.call(`/domains/${domain.id}/verify`, { method: "POST" });
    await sleepMs(30_000);
  }
  throw new Stop("DOMAIN_NOT_VERIFIED", "still not verified after 20 minutes; rerun with --apply");
}

main().catch((e) => { console.error(e.message); process.exit(1); });
