import { describe, expect, it } from "vitest";
import { AI_EMPLOYEE_ROSTER } from "../src/shared/registry/aiEmployees";
import { FIRM_DEPARTMENTS, firmDepartmentOf } from "../src/shared/registry/departments";

/** The firm's eleven departments (1 Jan 2027): every seat in exactly one, each with one owner and one result. */
const seats = AI_EMPLOYEE_ROSTER.map((e) => `aie_${e.name.toLowerCase()}`);

describe("the firm's department map", () => {
  it("puts every seat on the roster in exactly one department, and names no seat that is not on it", () => {
    expect(seats.length).toBeGreaterThanOrEqual(18);
    for (const s of seats) expect(FIRM_DEPARTMENTS.filter((d) => d.seats.includes(s)), s).toHaveLength(1);
    for (const s of FIRM_DEPARTMENTS.flatMap((d) => d.seats)) expect(seats, s).toContain(s);
  });

  it("gives each of the eleven one owner who sits in it, and one result", () => {
    expect(FIRM_DEPARTMENTS).toHaveLength(11);
    for (const d of FIRM_DEPARTMENTS) {
      expect(d.seats, d.name).toContain(d.owner);
      expect(d.result.length, d.name).toBeGreaterThan(10);
    }
  });

  it("keeps Willow alone, so the check on everyone reports to nobody it checks", () => {
    expect(firmDepartmentOf("aie_willow")?.seats).toEqual(["aie_willow"]);
  });

  it("names no department for a seat that does not exist", () => {
    expect(firmDepartmentOf("aie_nobody")).toBeNull();
  });
});
