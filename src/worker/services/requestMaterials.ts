import type { Env } from "../env";
import { isZip, typeOfName, unzipEntries } from "../effects/zipEntries";
import { bytesOfBase64, mailOf, requestAttachments, type Mail } from "../effects/mail";
import { missingMaterialsSection, readMissingMaterials, type MissingMaterial } from "../../shared/work/missingMaterials";
import type { ExecEmailSection } from "../../shared/email/execEmail";

/**
 * A CARD'S MATERIALS, FOR EVERY EMPLOYEE (23 Sep 2026, migration 0237).
 *
 * The files a requester sent — with the opening email (0221) or, since today, with any reply on the
 * card's own thread — and the list of what is still missing. One module, so the door, the thread,
 * Porter's Mac lane and every Worker-side chain read and write them the same way.
 */

export interface RequestAttachment {
  id: string;
  filename: string;
  media_type: string;
  bytes: number;
  eml_key: string;
  source?: "REQUEST" | "REPLY";
  created_at?: string;
  /** The merged job this file came over from (0402); null or absent means the card's own. */
  merged_from?: string | null;
}

export async function attachmentsFor(env: Env, cardId: string): Promise<RequestAttachment[]> {
  return (
    (await env.WP_OS_DB.prepare("SELECT id, filename, media_type, bytes, eml_key, source, created_at, merged_from FROM request_attachment WHERE work_card_id = ?1 ORDER BY created_at ASC").bind(cardId).all<RequestAttachment>())
      .results ?? []
  );
}

/**
 * KEEP THE FILES IN A MESSAGE AGAINST A CARD — the one mechanism, used by the door for the opening
 * email and by the thread for a reply. A name against the card and the stored .eml it lives in; the
 * bytes are extracted on demand. Without a stored message nothing can be kept, and that is said.
 */
/**
 * THE FILES INSIDE A ZIP, ON THE CARD (15 Nov 2026). Each file is put in R2 as itself (`zip-file/<card>/…`) and gets the
 * same `request_attachment` row an emailed file gets, so the job's package fetches it like any other attachment. A file
 * already filed from this archive is not filed twice. `dryRun` lists them and stores nothing.
 */
export async function fileZipContents(
  env: Env,
  input: { cardId: string | null; zipName: string; dataBase64: string; firmScope: string; source: "REQUEST" | "REPLY"; dryRun?: boolean },
): Promise<{ stored: string[]; unread: string[] }> {
  let zip: Uint8Array;
  try {
    zip = bytesOfBase64(input.dataBase64);
  } catch {
    return { stored: [], unread: [`${input.zipName} (its contents could not be decoded)`] };
  }
  const read = await unzipEntries(zip);
  const unread = read.skipped.map((s) => `${input.zipName}: ${s}`);
  const stored: string[] = [];
  for (const f of read.files) {
    const filename = `${input.zipName}/${f.name}`.slice(0, 200);
    if (input.dryRun || !input.cardId) { stored.push(filename); continue; }
    if (!env.WP_OS_DOCUMENTS) { unread.push(`${filename} (the document store is not bound)`); continue; }
    const twin = await env.WP_OS_DB.prepare("SELECT id FROM request_attachment WHERE work_card_id = ?1 AND filename = ?2 AND eml_key LIKE 'zip-file/%' LIMIT 1").bind(input.cardId, filename).first<{ id: string }>();
    if (!twin) {
      const key = `zip-file/${input.cardId}/${crypto.randomUUID()}`;
      await env.WP_OS_DOCUMENTS.put(key, f.bytes, { httpMetadata: { contentType: typeOfName(f.name) }, customMetadata: { zip: input.zipName.slice(0, 200), name: f.name.slice(0, 200) } });
      await env.WP_OS_DB.prepare("INSERT INTO request_attachment (id, work_card_id, filename, media_type, bytes, eml_key, firm_scope, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
        .bind(`ratt_${crypto.randomUUID()}`, input.cardId, filename, typeOfName(f.name), f.bytes.byteLength, key, input.firmScope, input.source)
        .run();
    }
    stored.push(filename);
  }
  return { stored, unread };
}

export async function storeAttachments(
  env: Env,
  input: { cardId: string; raw: string; mail?: Mail | null; emlKey: string | null; firmScope: string; source: "REQUEST" | "REPLY" },
): Promise<{ stored: string[]; attachments: number; unread: string[] }> {
  const { attachments, unread } = requestAttachments(await mailOf(input.raw, input.mail));
  const stored: string[] = [];
  if (input.emlKey) {
    for (const a of attachments) {
      /*
       * ONE ROW PER FILE PER STORED MESSAGE (27 Sep 2026). The same .eml can reach a card twice: a
       * stored message replayed from R2 after a door fix, or a reply read by the matcher onto the
       * card its stray twin was later merged into. Each pass used to add a row, and the BUILD brief
       * for wc_77f52b33 listed image0.jpeg twice. A file already on the card from this very message
       * is found and kept; its name is still reported, because it is on the card, which is the claim.
       */
      const twin = await env.WP_OS_DB.prepare("SELECT id FROM request_attachment WHERE work_card_id = ?1 AND eml_key = ?2 AND filename = ?3 LIMIT 1")
        .bind(input.cardId, input.emlKey, a.filename)
        .first<{ id: string }>();
      if (!twin) {
        await env.WP_OS_DB.prepare(
          "INSERT INTO request_attachment (id, work_card_id, filename, media_type, bytes, eml_key, firm_scope, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
          .bind(`ratt_${crypto.randomUUID()}`, input.cardId, a.filename, a.mediaType, a.bytes, input.emlKey, input.firmScope, input.source)
          .run();
      }
      stored.push(a.filename);
      // A ZIP IS ITS FILES (15 Nov 2026): each file inside is filed on the card too, named "<zip>/<path>".
      if (isZip(a.filename, a.mediaType)) {
        const inner = await fileZipContents(env, { cardId: input.cardId, zipName: a.filename, dataBase64: a.dataBase64, firmScope: input.firmScope, source: input.source });
        stored.push(...inner.stored);
        unread.push(...inner.unread);
      }
    }
  }
  return { stored, attachments: attachments.length, unread };
}

/**
 * THE FILES, FOR A PROMPT. Every Worker-side run of a card is handed this (through `steerFor` for
 * the chains, through the loop context for the general loop), so a file sent with a reply reaches
 * the next run whatever its kind. Empty when nothing was sent.
 */
export async function materialsForPrompt(env: Env, cardId: string): Promise<string> {
  const files = await attachmentsFor(env, cardId);
  if (files.length === 0) return "";
  return [
    "FILES THE PARTNER SENT (kept on the card; each opens by name on the card):",
    ...files.map((f) => `  • ${f.filename} (${f.media_type}, ${f.bytes} bytes) — ${f.source === "REPLY" ? "sent with a reply" : "sent with the request"}`),
  ].join("\n");
}

/** What the card still needs from the requester. */
export async function missingFor(env: Env, cardId: string): Promise<MissingMaterial[]> {
  const row = await env.WP_OS_DB.prepare("SELECT missing_materials_json FROM work_card WHERE id = ?1").bind(cardId).first<{ missing_materials_json: string | null }>();
  return readMissingMaterials(row?.missing_materials_json ?? "[]");
}

/**
 * THE CARD'S SECTION, FOR ANY EMAIL ABOUT IT — the one list, rendered by the one renderer. Null when
 * nothing is missing. `replyToRequester` (every ask, preview and generic DONE email) and the kinds
 * that send their own finished email (blog help, Productions monthly, the Productions hire search)
 * all read it here, so no email about a card can forget what is still missing.
 */
export async function missingSectionFor(env: Env, cardId: string, stage: "ASK" | "STILL"): Promise<ExecEmailSection | null> {
  return missingMaterialsSection(await missingFor(env, cardId), stage);
}

/** A finished email's sections with "Still missing" placed before "Your call" (or last). Unchanged when nothing is missing. */
export async function withStillMissing(env: Env, cardId: string, sections: readonly ExecEmailSection[]): Promise<ExecEmailSection[]> {
  const missing = await missingSectionFor(env, cardId, "STILL");
  if (!missing) return [...sections];
  const at = sections.findIndex((s) => s.label === "Your call");
  return at < 0 ? [...sections, missing] : [...sections.slice(0, at), missing, ...sections.slice(at)];
}

/** Replace the card's list with what the latest run found missing ([] clears it). */
export async function recordMissing(env: Env, cardId: string, items: readonly MissingMaterial[]): Promise<void> {
  await env.WP_OS_DB.prepare("UPDATE work_card SET missing_materials_json = ?2 WHERE id = ?1").bind(cardId, JSON.stringify(readMissingMaterials(items))).run();
}
