#!/usr/bin/env node
/**
 * NO UNDEFINED NAME IN A DUTY SCRIPT (25 Dec 2026). The duty scripts are plain .mjs, which `tsc --noEmit` never
 * reads, so a name nobody declared only fails when its line runs: "changeNames is not defined" crashed every
 * several-repo BUILD on a partner's card (#844). TypeScript's checker reads them here and reports ONLY names that do
 * not exist; their types are not judged.
 *
 * `--self-test` proves it still catches what it exists to catch.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DUTIES = path.join(ROOT, "scripts/duties");

/** TypeScript's codes for "that name does not exist", in each of its wordings. */
const UNDEFINED_NAME = new Set([2304, 2552, 2580, 2581, 2582, 2583, 2584, 2662, 2663, 18004]);

const scriptsIn = (dir) =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".mjs"))
    .map((f) => path.join(dir, f))
    .sort();

/** One line per finding; an empty list means every name in every file exists. */
export function undefinedNames(files) {
  const program = ts.createProgram(files, {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ["node"],
    typeRoots: [path.join(ROOT, "node_modules/@types")],
  });
  const found = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    const where = path.relative(ROOT, file);
    if (!source) {
      found.push(`${where}: not read by the checker`);
      continue;
    }
    // Each of these comments would hide a finding, so none is allowed here.
    if (/^\s*\/[/*]\s*@ts-(nocheck|ignore|expect-error)/m.test(readFileSync(file, "utf8"))) found.push(`${where}: @ts-nocheck, @ts-ignore or @ts-expect-error hides an undefined name`);
    const broken = program.getSyntacticDiagnostics(source);
    const unknown = program.getSemanticDiagnostics(source).filter((d) => UNDEFINED_NAME.has(d.code));
    for (const d of [...broken, ...unknown]) {
      const { line } = source.getLineAndCharacterOfPosition(d.start ?? 0);
      found.push(`${where}:${line + 1}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
    }
  }
  return found;
}

function selfTest() {
  const dir = mkdtempSync(path.join(tmpdir(), "no-undefined-names-"));
  const fixture = (name, body) => {
    writeFileSync(path.join(dir, name), body);
    return path.join(dir, name);
  };
  try {
    const cases = [
      ["the #844 crash", "export function f(rows) {\n  const names = new Set();\n  for (const r of rows) changeNames.add(r);\n  return names;\n}\n", 1],
      ["a shorthand property", "export const f = () => ({ changeName });\n", 1],
      ["a hidden file", "// @ts-nocheck\nexport const f = () => nothing;\n", 1],
      ["a line told to expect an error", "// @ts-expect-error\nexport const f = () => nothing;\n", 1],
      ["a clean script", "import path from 'node:path';\nexport const f = (x) => path.join(process.cwd(), String(x), new URL('file:///').href);\n", 0],
    ];
    let failed = 0;
    for (const [i, [label, body, expected]] of cases.entries()) {
      const found = undefinedNames([fixture(`case-${i}.mjs`, body)]);
      if (found.length !== expected) {
        failed += 1;
        console.error(`SELF-TEST FAIL ${label}: expected ${expected}, got ${found.length}\n${found.join("\n")}`);
      }
    }
    if (failed) process.exit(1);
    console.log(`no-undefined-names self-test: ${cases.length} cases passed`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const files = scriptsIn(DUTIES);
  if (!files.length) {
    console.error("NAMED STOP [NO_DUTY_SCRIPTS]: scripts/duties holds no .mjs, so nothing was checked.");
    process.exit(1);
  }
  const found = undefinedNames(files);
  if (found.length) {
    console.error(`Undefined name in a duty script; it would crash when its line runs:\n${found.join("\n")}`);
    process.exit(1);
  }
  console.log(`no-undefined-names: ${files.length} duty scripts, every name exists`);
}
