import { describe, expect, it } from "vitest";
import { centralToday, loadList, problems, readRepo, rosterChiefs } from "../scripts/validate/every-chief-has-every-capability.mjs";

/*
 * WREN AND WALKER ARE FULL AGENTS (her ask 10 Dec 2026). The one list, src/shared/chiefs/full-agents.json, accounts for
 * every capability of every chief of staff on the roster; this file is the CI gate that fails on any gap.
 */
describe("every chief of staff has every capability", () => {
  it("the roster names Wren and Walker as its chiefs of staff, and the list has no gap", () => {
    const chiefs = rosterChiefs();
    expect([...chiefs].sort()).toEqual(["Walker", "Wren"]);
    expect(problems(loadList(), { today: centralToday(), read: readRepo, chiefs })).toEqual([]);
  });

  it("fails on each kind of gap (self-test)", () => {
    const files: Record<string, string> = { "a.mjs": "export const browse = 1;" };
    const read = (p: string) => files[p] ?? null;
    const base = () => ({
      ruling: { brain: "west-peek-ventures", date: "2026-11-23", words: "Wren and Walker are Claude agents" },
      capabilities: [{ id: "browser", what: "a real browser" }, { id: "posting", what: "posts" }],
      agents: { Wren: {
        browser: { state: "have", proof: [{ path: "a.mjs", shows: "browse" }] } as Record<string, unknown>,
        posting: { state: "her_ruling", brain: "west-peek", date: "2026-11-29", words: "she presses post herself" } as Record<string, unknown>,
      } as Record<string, Record<string, unknown>> } as Record<string, Record<string, Record<string, unknown>>>,
    });
    const opts = { today: "2026-12-10", read, chiefs: ["Wren"] };
    const fails = (mutate: (d: ReturnType<typeof base>) => void) => { const d = base(); mutate(d); return problems(d, opts).length > 0; };
    expect(fails(() => {}), "a complete list passes").toBe(false);
    expect(fails((d) => { d.agents.Wren!.browser = { state: "missing", loop: "15s8rb", due: "2026-12-10" }; }), "due today still passes").toBe(false);
    expect(fails((d) => { d.agents.Wren!.browser = { state: "missing", loop: "15s8rb", due: "2026-12-09" }; }), "past due").toBe(true);
    expect(fails((d) => { d.agents.Wren!.browser = { state: "missing", due: "2026-12-20" }; }), "no loop").toBe(true);
    expect(fails((d) => { (d.agents.Wren!.browser!.proof as Array<{ path: string }>)[0]!.path = "gone.mjs"; }), "file gone").toBe(true);
    expect(fails((d) => { (d.agents.Wren!.browser!.proof as Array<{ shows: string }>)[0]!.shows = "launchBrowser"; }), "text gone").toBe(true);
    expect(fails((d) => { (d.agents.Wren!.browser!.proof as Array<{ path: string }>)[0]!.path = "../a.mjs"; }), "outside the repo").toBe(true);
    expect(fails((d) => { delete d.agents.Wren!.posting; }), "a capability left out").toBe(true);
    expect(fails((d) => { d.agents.Wren!.browser = { state: "partial" }; }), "a fourth state").toBe(true);
    expect(fails((d) => { d.agents.Wren!.posting!.words = ""; }), "her_ruling without her words").toBe(true);
    expect(fails((d) => { d.agents.Zed = d.agents.Wren!; }), "not a chief").toBe(true);
    expect(fails((d) => { d.agents = {}; }), "zero agents (Rule 0)").toBe(true);
    expect(fails((d) => { d.capabilities = []; d.agents.Wren = {}; }), "zero capabilities (Rule 0)").toBe(true);
    expect(problems(base(), { ...opts, chiefs: ["Wren", "Walker"] }), "a roster chief left off the list").toContain("Walker: a chief of staff on the roster is not on the list");
  });
});
