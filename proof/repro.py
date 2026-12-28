"""The flake, reproduced on a runner: slow every database call of the FIRST send, as a busy runner does.
The old test (main's) must fail with CI's own message; the fixed test must pass under the same delay."""
import pathlib, subprocess

test = pathlib.Path("tests/stuckLadder.test.ts")
keep = test.read_text()

SLOW = """    let statements = 0;
    const raw = new WeakMap<object, D1PreparedStatement>();
    const later = async <T>(run: () => Promise<T>) => { statements++; if (__DELAY__) await new Promise((r) => setTimeout(r, __DELAY__)); return run(); };
    const slowed = (s: D1PreparedStatement): D1PreparedStatement => {
      const w = {
        bind: (...a: unknown[]) => slowed(s.bind(...a)),
        first: (...a: []) => later(() => s.first(...a)),
        all: () => later(() => s.all()),
        run: () => later(() => s.run()),
      } as unknown as D1PreparedStatement;
      raw.set(w, s);
      return w;
    };
    const slow = {
      prepare: (sql: string) => slowed(env.WP_OS_DB.prepare(sql)),
      batch: (list: D1PreparedStatement[]) => later(() => env.WP_OS_DB.batch(list.map((s) => raw.get(s) ?? s))),
    } as unknown as D1Database;
    const started = Date.now();
    const first = sendHeldStuckAlarms({ ...env, WP_OS_DB: slow }, at(AFTER_WREN));
"""
SEND = 'if (String(url).includes("api.resend.com") && calls++ === 0) '
FIRST = "    const first = sendHeldStuckAlarms(env, at(AFTER_WREN));\n"
PRINT = "process.stdout.write(`PROBE reached the sender after ${Date.now() - started} ms and ${statements} statements\\n`); "


def probed(src, delay):
    head, mark, body = src.partition("a tick while the first send is still on its way")
    assert mark and SEND in body and FIRST in body
    if SEND + "await gate;" in body:
        body = body.replace(SEND + "await gate;", SEND + "{ " + PRINT + "await gate; }", 1)
    else:
        body = body.replace(SEND + "{ ", SEND + "{ " + PRINT, 1)
    body = body.replace(FIRST, SLOW.replace("__DELAY__", str(delay)), 1)
    return head + mark + body


for version in ("old", "new"):
    source = pathlib.Path(f"proof/stuckLadder.{version}.txt").read_text()
    for delay in (0, 40):
        test.write_text(probed(source, delay))
        p = subprocess.run(["npx", "vitest", "run", str(test), "-t", "still on its way"], capture_output=True, text=True)
        out = p.stdout + p.stderr
        lines = [l.strip() for l in out.splitlines() if "PROBE" in l or l.strip().startswith(("Tests ", "→", "AssertionError"))]
        print(f"REPRO {version} test, {delay} ms per database call: rc={p.returncode}")
        for l in lines[:4]:
            print("      " + l[:220])
test.write_text(keep)
