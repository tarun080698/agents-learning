/** Card types that ask for the one thing to do next (kept separate from the engine so tests state the rule themselves). */
export const PRIMARY_TYPES: ReadonlySet<string> = new Set(["ask", "options", "day_plan", "dining", "checklist", "review", "gate"]);
