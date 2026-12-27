/**
 * A copy of `land`'s three-reads rule (seq-bin pov-gates.mjs, `readsProblem`), for CI, which has no ~/bin. On the
 * developer's Mac the test asks the real one instead. A cited `customer-read:` always fails here: CI has no read log.
 */
const words = (s) => String(s).split(/[\s/]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));

export function readsProblem(s) {
  if (!s || !String(s).trim()) return "no --reads";
  const parts = {};
  for (const seg of String(s).split("|")) {
    const m = seg.match(/^\s*(expert|buyer|lawyer)\s*:\s*([\s\S]*)$/i);
    if (m) parts[m[1].toLowerCase()] = m[2].trim();
  }
  const out = [];
  for (const k of ["expert", "buyer", "lawyer"]) {
    const v = parts[k];
    if (v === undefined) {
      out.push(`no ${k}: read`);
      continue;
    }
    const na = v.match(/^(?:n\/a|none)\b\s*(?:\u2014|\u2013|--|-|:|,)?\s*(.*)$/i);
    if (na) {
      if (k !== "lawyer") out.push(`the ${k} read cannot be n/a`);
      else if (words(na[1]).length < 4) out.push("lawyer: n/a needs why, 4+ words");
      continue;
    }
    if (words(v).length < 4) out.push(`the ${k} read needs 4+ words`);
    if (/customer-read:/i.test(v)) out.push(`the ${k} read cites a read this copy cannot check`);
  }
  return out.length ? out.join("; ") : null;
}
