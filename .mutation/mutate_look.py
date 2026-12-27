"""Mutation proof for PR 889: baseline both test files, then undo one fix at a time and run its test."""
import os
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
L = 'src/worker/services/chiefLookAhead.ts'
B = 'src/worker/services/chiefMailBundle.ts'
S = 'src/shared/work/lookAhead.ts'
R = 'src/worker/services/chiefReminderRequests.ts'
TL = 'tests/chiefLookAhead.test.ts'
TB = 'tests/chiefMailBundle.test.ts'

# name, [(file, old, new)], test file, test name
M = [
    ('stop-code-first', [(R, "const bare = Boolean(input.noteThread) && /^(?:stop|unsubscribe)[.!]*$/i.test(words);", "const bare = false;")], TL, 'ends it on the word stop alone'),
    ('short-line-cut', [(S, "export const LINE_CAP = 300;", "export const LINE_CAP = 120;"), (S, "if (link) return line.slice(0, link.index + link[0].length);", "")], TL, 'carries the whole preview link'),
    ('half-link-in-title', [(L, '.replace(/https?:\\/\\/\\S*/g, "")', '')], TL, 'carries the whole preview link'),
    ('ask-not-standing-counted', [(L, "if (!asked?.split(/[,\\s]+/).includes(partner.email.toLowerCase())) continue;", "")], TL, 'leaves out a change already merged'),
    ('merged-counted', [(L, 'if (states.includes("CLOSED") || !states.includes("OPEN")) continue;', "")], TL, 'leaves out a change already merged'),
    ('unread-pr-ignored', [(L, 'if (states.includes("UNREAD")) throw new Error("a pull request behind a waiting card could not be read");', "")], TL, 'holds the note when the pull request'),
    ('switch-not-reread-at-send', [(L, 'if (!gate.on || gate.unread) return "off";', "")], TL, 'wins over a note already written'),
    ('wren-no-ignored', [(L, "if (!read.approve) return await refuse(", "if (false) return await refuse(")], TL, 'is not sent when Wren says no'),
    ('lp-name-goes', [(L, 'if (committedLpNamedIn([`${letter.subject}\\n${letter.text}`], unsent) !== null) return', 'if (false) return')], TL, 'never names an LP'),
    ('read-failure-is-nothing', [(L, "return await hold(`couldn't check: ${", "return await nothing(`couldn't check: ${")], TL, 'says it could not check'),
    ('two-ticks-both-send', [(L, 'if (claimed.meta.changes !== 1) return "done_today";', "")], TL, 'two ticks find it already written'),
    ('day-claim-ignored', [(L, 'if (claim.meta.changes !== 1) {', 'if (false) {')], TL, 'is not sent when Wren says no'),
    ('two-bundle-ticks', [(B, "if (got.meta.changes === 1) mine.push(", "mine.push(")], TB, 'is sent once when two ticks'),
    ('bundle-fail-loses', [(B, "if (theirs.length > 1 && (await sendBundle(env, theirs, partner, now))) {", "if (theirs.length > 1 && ((await sendBundle(env, theirs, partner, now)) || true)) {")], TB, 'goes by itself when the bundle will not go'),
    ('confirm-laid-out', [(R, "if (!stopped.reminders) {", "if (!stopped.reminders) { return { ...stopped, confirmed: (await sendOrPreview(env, { kind: 'confirmation', to: actor.email, cardAsked: null, objectType: 'chief_reminder_setting', objectId: chiefId, firmScope: HOME_FIRM_SCOPE, actorId: chiefId, email: { employee: stopped.chief.employee.name, what: 'Monday update off', tldr: stopped.detail, sections: [] }, events })).sent };")], TL, 'ends it when he replies stop to the note itself'),
]


def vitest(files, name=None):
    cmd = ['npx', 'vitest', 'run', *files, '--reporter=dot']
    if name:
        cmd += ['-t', name]
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=600, env={**os.environ, 'NO_COLOR': '1', 'FORCE_COLOR': '0'})
    out = re.sub(r'\x1b\[[0-9;]*m', '', r.stdout + r.stderr)
    tally = [x.strip() for x in out.splitlines() if x.strip().startswith('Tests ')]
    why = [x.strip() for x in out.splitlines() if 'Error:' in x or 'AssertionError' in x]
    return r.returncode, (tally[-1] if tally else 'no tally'), (why[0][:160] if why else ''), out


only = sys.argv[1:]
if only == ['baseline']:
    code, tally, why, out = vitest([TL, TB])
    print(f'BASELINE exit {code} {tally}', flush=True)
    if code != 0:
        print(out[-3000:])
        sys.exit(1)
    sys.exit(0)

bad = 0
for name, edits, test, title in M:
    if only and name not in only:
        continue
    originals = {rel: (ROOT / rel).read_text() for rel, _, _ in edits}
    try:
        missing = False
        for rel, old, new in edits:
            path = ROOT / rel
            text = path.read_text()
            if text.count(old) != 1:
                print(f'{name}: ANCHOR FOUND {text.count(old)} TIMES: {old[:60]}', flush=True)
                missing = True
                break
            path.write_text(text.replace(old, new))
        if missing:
            bad += 1
            continue
        code, tally, why, _ = vitest([test], title)
    finally:
        for rel, text in originals.items():
            (ROOT / rel).write_text(text)
    red = code != 0 and 'failed' in tally
    bad += 0 if red else 1
    print(f"{name}: {'RED' if red else 'NOT RED'} :: {title} :: {tally} :: {why}", flush=True)
print('not red:', bad)
sys.exit(1 if bad else 0)
