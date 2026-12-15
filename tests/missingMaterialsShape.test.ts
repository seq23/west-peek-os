import { describe, expect, it } from "vitest";
import { readResult, splitMaterial } from "../scripts/duties/web-property-change.mjs";

const build = (missing: unknown) => JSON.stringify({ phase: "BUILD", status: "ok", pr_url: "https://github.com/o/r/pull/1", missing_materials: missing });

// wc_add618eb (14 Dec 2026): a good build was charged a whole attempt because each missing item came back as
// "ITEM — WHERE" text instead of { item, where }.
describe("missing materials written as 'item — where'", () => {
  it("is read as the same answer", () => {
    const { result, problem } = readResult(build(["How the winner is drawn — the voter-prize section of the Official Rules"]), "BUILD");
    expect(problem).toBeNull();
    expect(result?.missing_materials).toEqual([{ item: "How the winner is drawn", where: "the voter-prize section of the Official Rules" }]);
  });

  it("still refuses an entry that names only the thing", () => {
    expect(readResult(build(["the logo"]), "BUILD").problem).toMatch(/missing_materials must be/);
    expect(readResult(build([{ item: "the logo" }]), "BUILD").problem).toMatch(/missing_materials must be/);
  });

  it("leaves a proper entry alone", () => {
    expect(splitMaterial({ item: "a", where: "b" })).toEqual({ item: "a", where: "b" });
    expect(splitMaterial("photo - the header")).toEqual({ item: "photo", where: "the header" });
  });
});
