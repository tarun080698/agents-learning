import type { MockFn } from "../shared/types";
import { deterministicFindings } from "./checks";

export const mock: MockFn<"critic"> = (input) => {
  const findings = deterministicFindings(input);
  const { scope } = input;
  return {
    output: { findings },
    notes: scope === "days" ? ["checking weekdays and opening hours", "checking transfers and pace"] : ["re-checking every decision", "checking deadlines and budget", findings.some((f) => f.severity === "blocker") ? "found something that blocks locking" : "no blockers"],
  };
};
