// The run around sponsor-names-apply.mjs: reads the private input file, opens the database, stops by name.
// Exit 0 done, 2 stopped or something unsure. Nothing is written without apply.
import { readFileSync } from "node:fs";
import { sqlText } from "./sponsor-plan-source.mjs";
import { applySponsorNames, lineFor, readRows } from "./sponsor-names-apply.mjs";

/** The Worker's D1 calls over `wrangler d1 execute`. A dry run cannot write, whatever it is asked. */
export function database(run, { apply }) {
  return {
    prepare: (sql) => {
      const bound = (...values) => {
        const text = sql.replace(/\?(\d+)/g, (_, n) => sqlText(values[Number(n) - 1]));
        return {
          first: async () => (await run(text))[0] ?? null,
          all: async () => ({ results: await run(text) }),
          run: async () => {
            if (!apply) throw new Error("a dry run does not write");
            await run(text);
            return {};
          },
        };
      };
      return { bind: bound };
    },
    // takeBack writes its three rows together; here they go one after another, and a rerun repeats what is missing.
    batch: async (statements) => {
      for (const statement of statements) await statement.run();
    },
  };
}

const stop = (name, why) => ({ code: 2, lines: [`NAMED STOP [${name}] ${why}`] });

export async function runSponsorNames({ run, inputPath, apply = false, local = false, apiKey, ...deps }) {
  if (apply && local) return stop("LOCAL_APPLY", "--apply writes production only; run it without --local");
  if (apply && !apiKey) return stop("NO_NEVERBOUNCE_KEY", "WP_OS_NEVERBOUNCE_API_KEY is not set; run it under npm run vault:run");
  let text;
  try { text = readFileSync(inputPath, "utf8"); } catch { return stop("CONTACTS_UNREAD", `the input file could not be read: ${inputPath}`); }
  const input = readRows(text);
  if (!input.ok) return stop("CONTACTS_UNREAD", input.why);

  let results;
  try {
    const env = { WP_OS_DB: database(run, { apply }), WP_OS_NEVERBOUNCE_API_KEY: apiKey };
    results = await applySponsorNames({ ...deps, env, rows: input.rows, apply });
  } catch (error) {
    return stop("DEALS_UNREAD", `the deals could not be read: ${String(error?.message ?? error).slice(0, 200)}`);
  }

  const count = (outcome) => results.filter((r) => r.outcome === outcome).length;
  const lines = [
    apply ? "APPLY: writing to production. Nothing is sent." : "DRY RUN: nothing written, NeverBounce not asked. Nothing is sent.",
    ...results.map(lineFor),
    `${input.rows.length} brands in the file: ${["written", "would-write", "corrected", "would-correct", "held", "unsure", "nothing-to-do", "no-such-brand"].map((o) => `${o} ${count(o)}`).join(", ")}`,
  ];
  const bad = count("unsure") + count("no-such-brand");
  if (bad) lines.push(`NAMED STOP [NOT_ALL_SETTLED] ${bad} could not be settled; fix what the lines say and run it again`);
  return { code: bad ? 2 : 0, lines };
}
