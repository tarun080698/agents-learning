import { FLAG_DEFAULTS, FLAG_SPECS, JOURNEY_FLAGS, coerceFlags, saveFlag, type FlagKey, type FlagSpec, type Flags } from "@trip/engine";
import type { Db } from "./engine";

/** What /admin shows under "Flags": every flag's spec, its default, the value in effect and whether a row overrides it. */
export interface FlagSettings {
  specs: readonly FlagSpec[];
  defaults: Flags;
  values: Flags;
  /** Keys whose value differs from the code default because of a row in `feature_flags`. */
  overridden: FlagKey[];
  /** When each overriding row was last written (ISO). */
  updatedAt: Partial<Record<FlagKey, string>>;
  /** Flags a trip keeps as they were when it was created; the rest are read live. */
  journey: readonly FlagKey[];
}

export interface FlagRow { key: string; value: unknown; updated_at: Date | string | null }

/** Pure: table rows in, the admin payload out. Unknown keys and malformed values are ignored, as the engine ignores them. */
export function flagSettings(rows: FlagRow[]): FlagSettings {
  const values = coerceFlags(Object.fromEntries(rows.map((r) => [r.key, r.value])));
  const overridden = FLAG_SPECS.map((s) => s.key).filter((k) => values[k] !== FLAG_DEFAULTS[k]);
  const updatedAt: Partial<Record<FlagKey, string>> = {};
  for (const r of rows) {
    const key = overridden.find((k) => k === r.key);
    if (key && r.updated_at != null) updatedAt[key] = r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at);
  }
  return { specs: FLAG_SPECS, defaults: FLAG_DEFAULTS, values, overridden, updatedAt, journey: JOURNEY_FLAGS };
}

/** Read straight from the table (not the engine's few-second cache), so a save is visible in its own response. */
export async function loadFlagSettings(db: Db): Promise<FlagSettings> {
  return flagSettings(await db<FlagRow[]>`select key, value, updated_at from public.feature_flags`);
}

/** Saves one flag through the engine (validates, clamps, and removes the row when the value is the default). Returns an error or null. */
export async function saveFlagSetting(db: Db, input: { key?: unknown; value?: unknown }): Promise<string | null> {
  if (typeof input.key !== "string" || !("value" in input)) return "Send a flag key and a value.";
  return saveFlag(db, input.key, input.value);
}
