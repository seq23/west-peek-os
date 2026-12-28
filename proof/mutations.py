"""Each changed test must go red when what it proves is broken. One file at a time, filtered; files restored after."""
import pathlib, subprocess, sys

root = pathlib.Path.cwd()


def run(test_file, name):
    # An empty name runs the whole file: meetLive's tests lean on each other, so no filter of them is green alone.
    p = subprocess.run(["node_modules/.bin/vitest", "run", test_file] + (["-t", name] if name else []), cwd=root, capture_output=True, text=True)
    out = p.stdout + p.stderr
    keep = [l.strip() for l in out.splitlines() if ("PROBE" in l or l.strip().startswith(("Tests ", "→", "AssertionError", "× ")))]
    lines = out.splitlines()
    mine = [lines[i + n].strip() for i, l in enumerate(lines) if "×" in l and "end to end" in l for n in (0, 1)]
    return p.returncode, mine or keep[:4]


def mutate(label, path, old, new, test_file, name, count=1):
    if not label.startswith("meet"):  # the other rows are proven on run 52332833645
        return
    f = root / path
    before = f.read_text()
    if before.count(old) < 1:
        print("MUTATION NOT APPLIED", label)
        return
    base_rc, base_lines = run(test_file, name)
    print(("BASE OK  " if base_rc == 0 else "BASE RED ") + name + " | " + " ".join(base_lines)[:160])
    f.write_text(before.replace(old, new, count))
    try:
        rc, lines = run(test_file, name)
    finally:
        f.write_text(before)
    print(("RED  " if rc else "GREEN") + " " + label)
    for l in lines:
        print("      " + l[:200])
    sys.stdout.flush()


S = "tests/stuckLadder.test.ts"
T = "still on its way"
mutate("stuck: the one-sender claim always says yes", "src/worker/services/workSweep.ts",
       "  return claimEvent(env, `${prefix}${seen?.n ?? 0}`, {", "  return true || claimEvent(env, `${prefix}${seen?.n ?? 0}`, {", S, T)
mutate("stuck: the first call ends without ever sending", "src/worker/services/workSweep.ts",
       "      if (await climbLadder(env, card, JSON.parse(card.held_json) as HeldAlarm, now)) sent++;\n", "", S, T)
mutate("lease: never renewed while the attempt works", "src/worker/services/workSweep.ts",
       "const stopKeepingLease = keepLease(env, card.id, now, options.leaseRenewMs ?? LEASE_RENEW_MS);",
       "const stopKeepingLease = keepLease(env, card.id, now, 3_600_000);", "tests/workSweep.test.ts", "keeps its lease while it works")
mutate("big mail: the second message does not wait its turn", "src/worker/effects/mail.ts",
       "  if (!(rawSize < BIG_MAIL_BYTES)) {", "  if (false) {", "tests/bigPartnerMail.test.ts", "two big replies at once")

# The five-second budgets (meetLive, subscriptionSeats): break what each waits for.
mutate("seats: the run is never parked for Codex (switch left off)", "tests/subscriptionSeats.test.ts",
       "    await backupSwitch(true);\n    const stub = failingVendor();", "    await backupSwitch(false);\n    const stub = failingVendor();",
       "tests/subscriptionSeats.test.ts", "an exhausted Claude Code is never parked")
mutate("meet: the join never records LISTENING", "src/worker/services/meetLive.ts",
       ", \"meet_live_listening\", ", ", \"meet_live_joining\", ", "tests/meetLive.test.ts", "", -1)
