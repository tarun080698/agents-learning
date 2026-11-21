import type { Db } from "./contracts";
import { jsonb } from "./db";
import { emitCard } from "./ops";
import type { OptionRec, TripState } from "./state";

const WALKABLE_KEY = "stay.walkable";

function promptOnce(s: TripState, key: string, label: string, value: unknown): void {
  if (s.meta.memoryPrompted || s.memories.some((m) => m.key === key)) return;
  s.meta.memoryPrompted = true;
  emitCard(s, { type: "memory_prompt", key, label, value }, { state: "shown" });
  s.event("memory.proposed", { key });
}

/** A clear pattern in a stay choice (picked the most walkable by a margin) is proposed once per trip, never saved silently. */
export function memoryFromStayChoice(s: TripState, chosen: OptionRec, alternatives: OptionRec[]): void {
  if (chosen.data.kind !== "stay" || chosen.data.walkMinToCenter == null) return;
  const mine = chosen.data.walkMinToCenter;
  const others = alternatives.flatMap((a) => (a.data.kind === "stay" && a.data.walkMinToCenter != null ? [a.data.walkMinToCenter] : []));
  if (others.length === 0 || mine > 12) return;
  if (others.every((w) => w > mine) && others.some((w) => w >= mine + 3)) {
    promptOnce(s, WALKABLE_KEY, "Remember that you like staying walkable to the center?", { maxWalkMinToCenter: 15 });
  }
}

export function memoryFromRejection(s: TripState, option: OptionRec, reason: string | null | undefined): void {
  if (option.data.kind !== "stay" || !reason) return;
  if (/\b(far|walk|walking|distance|remote|out of the way)\b/i.test(reason)) {
    promptOnce(s, WALKABLE_KEY, "Remember that you like staying walkable to the center?", { maxWalkMinToCenter: 15 });
  }
}

const humanize = (key: string): string => {
  const t = key.replace(/[._-]+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export async function listMemories(db: Db, args: { userId: string }): Promise<{ id: string; key: string; label: string; value: unknown; hard: boolean; source: string; confidence: number }[]> {
  const rows = await db`select id, key, value, hard, source, confidence, evidence from memories where user_id = ${args.userId} order by updated_at desc`;
  return rows.map((r) => {
    const ev = Array.isArray(r.evidence) ? (r.evidence as { label?: unknown }[]) : [];
    const label = ev.map((e) => e?.label).find((l): l is string => typeof l === "string" && l.length > 0);
    return {
      id: r.id as string, key: r.key as string, label: label ?? humanize(r.key as string), value: r.value as unknown,
      hard: Boolean(r.hard), source: r.source as string, confidence: Number(r.confidence),
    };
  });
}

export async function deleteMemory(db: Db, args: { userId: string; id: string }): Promise<void> {
  await db`delete from memories where id = ${args.id} and user_id = ${args.userId}`;
}

/** Stated preferences are saved immediately (used by callers that capture explicit statements). */
export async function saveStatedMemory(db: Db, args: { userId: string; key: string; value: unknown; hard?: boolean; label?: string }): Promise<void> {
  await db`
    insert into memories (user_id, key, value, hard, source, confidence, evidence)
    values (${args.userId}, ${args.key}, ${jsonb(db, args.value ?? null)}, ${args.hard ?? false}, 'stated', 1, ${jsonb(db, args.label ? [{ label: args.label }] : [])})
    on conflict (user_id, key) do update set value = excluded.value, hard = excluded.hard, source = 'stated', confidence = 1, updated_at = now()`;
}
