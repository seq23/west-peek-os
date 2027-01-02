import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DepartmentAnswer, SeatAnswer } from "../src/client/components/WhoAnswers";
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

  it("shows one name for each result: the owner answers, everyone else works in it", () => {
    const seat = (id: string) => renderToStaticMarkup(createElement(SeatAnswer, { id }));
    for (const d of FIRM_DEPARTMENTS) {
      expect(renderToStaticMarkup(createElement(DepartmentAnswer, { name: d.name }))).toContain(" answers for: ");
      for (const s of d.seats) expect(seat(s).includes(">Answers for: "), s).toBe(s === d.owner);
    }
    expect(seat("aie_wynn")).toContain("Works in Events &amp; Commercial Partnerships. Parker answers for it.");
    expect(renderToStaticMarkup(createElement(DepartmentAnswer, { name: "Events & Commercial Partnerships" }))).toContain("Parker answers for: ");
    const page = readFileSync("src/client/pages/EmployeesPage.tsx", "utf8");
    expect(page).toContain("<DepartmentAnswer name={team} />");
    expect(page).toContain("<SeatAnswer id={id} />");
  });
});
