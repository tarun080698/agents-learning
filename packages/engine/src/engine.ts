import { randomUUID } from "node:crypto";
import { Action } from "@trip/protocol";
import type { TripSummary, TripView } from "@trip/protocol";
import { inputsHash } from "./algos";
import type { Db, EngineApi } from "./contracts";
import { intakeIn } from "./context";
import { jsonb } from "./db";
import { getDossier, getSharedDossier, isUuid } from "./dossier";
import { forkTrip } from "./fork";
import { EngineError } from "./errors";
import { bookingFileInfo } from "./files";
import { loadFlags } from "./flags";
import { fxNeeded, lookupFx, refreshFx, storeFx } from "./fx";
import { deleteMemory, listMemories } from "./memory";
import { emitCard } from "./ops";
import { applyAction } from "./reducer";
import { loadState, persist } from "./state";
import { ensureTask } from "./tasks";
import { snapshot, tick } from "./tick";
import { buildView, summaryOf } from "./view";

async function createTrip(db: Db, args: { ownerId: string; prompt: string }): Promise<{ tripId: string }> {
  const prompt = args.prompt.trim();
  if (!prompt) throw new EngineError("empty_prompt", "Tell me where you would like to go.");
  const tripId = randomUUID();
  // The flag values this trip starts with stay with it: its journey is shaped by them, and insights group by them.
  const flags = await loadFlags(db);
  await db.begin(async (tx) => {
    await tx`insert into trips (id, owner_id, status, title, brief, flags) values (${tripId}, ${args.ownerId}, 'draft', 'New trip', ${jsonb(tx, { rawPrompt: prompt })}, ${jsonb(tx, flags)})`;
    await tx`select pg_advisory_xact_lock(hashtext(${tripId}))`;
    const s = await loadState(tx, tripId);
    if (!s) throw new Error("trip row vanished during creation");
    s.actor = { kind: "user", id: args.ownerId };
    s.event("trip.created", { prompt });
    s.addSlot({ slotId: "brief", kind: "brief", required: true, dependsOn: [], status: "researching" });
    emitCard(s, { type: "user_message", text: prompt }, { state: "shown" });
    ensureTask(s, { agent: "intake", slotId: "brief", hash: inputsHash({ prompt }), input: intakeIn(s, prompt) });
    s.trip.progress = { required: 1, decided: 0 };
    s.meta.nextAction = "Researching";
    await persist(tx, s);
  });
  return { tripId };
}

async function dispatch(db: Db, args: { tripId: string; userId: string; action: Action }): Promise<{ ok: true; seq: number } | { ok: false; error: string }> {
  const parsed = Action.safeParse(args.action);
  if (!parsed.success) return { ok: false, error: "That action is not valid." };
  if (!isUuid(args.tripId)) return { ok: false, error: "Trip not found." };
  const owner = await db`select owner_id from trips where id = ${args.tripId}`;
  if (owner[0]?.owner_id !== args.userId) return { ok: false, error: "Trip not found." };
  try {
    const { seq } = await tick(db, args.tripId, { kind: "user", id: args.userId }, async (s, tx) => {
      if (s.trip.ownerId !== args.userId) throw new EngineError("not_found", "Trip not found.");
      // An uploaded confirmation is looked up here (the reducer does no I/O): it must belong to this trip.
      if (parsed.data.type === "booking_submit" && parsed.data.fileId) {
        s.fileInfo = await bookingFileInfo(tx, { tripId: args.tripId, fileId: parsed.data.fileId });
        if (!s.fileInfo) throw new EngineError("unknown_file", "That file is not attached to this trip. Upload it again.");
      }
      applyAction(s, parsed.data);
    });
    // A brief edit may have changed the currency prices are shown in: the rate is fetched now, not at the next task.
    if (parsed.data.type === "edit_brief" || parsed.data.type === "gate") await refreshFx(db, args.tripId);
    return { ok: true, seq };
  } catch (err) {
    if (err instanceof EngineError) return { ok: false, error: err.message };
    throw err;
  }
}

async function getTripView(db: Db, args: { tripId: string; userId: string }): Promise<TripView | null> {
  if (!isUuid(args.tripId)) return null;
  const s = await snapshot(db, args.tripId);
  if (!s || s.trip.ownerId !== args.userId) return null;
  // A missing or old rate is looked up as the view is built (briefly, and stored for the next one). No tick runs.
  const need = fxNeeded(s.trip.brief.budget, s.meta.fx);
  if (need) {
    const fx = await lookupFx(need, 1_500);
    if (fx) {
      s.meta.fx = fx;
      await storeFx(db, args.tripId, fx).catch(() => {});
    }
  }
  return buildView(s);
}

async function listTrips(db: Db, args: { userId: string }): Promise<TripSummary[]> {
  const rows = await db`
    select id, title, status, version, brief, progress,
      jsonb_build_object('nextAction', next_action->'nextAction', 'bookingProgress', next_action->'bookingProgress', 'returned', (next_action->'debrief'->>'returnedAt') is not null) as next_action, updated_at
    from trips where owner_id = ${args.userId} and status <> 'archived' order by updated_at desc limit 200`;
  return rows.map((r) => summaryOf(r as unknown as Parameters<typeof summaryOf>[0]));
}

export const engine: EngineApi = { createTrip, forkTrip, dispatch, getTripView, listTrips, getDossier, getSharedDossier, listMemories, deleteMemory };
