import * as engineModule from "@trip/engine";
import * as toolsModule from "@trip/tools";
import type { Db, EngineApi } from "@engine-contracts";

export type { Db, EngineApi };

interface EngineModule {
  engine?: EngineApi;
  createDb?: () => Db;
}
interface ToolsModule {
  fetchPlacePhoto?: (ref: string, w: number) => Promise<{ bytes: Uint8Array; contentType: string }>;
}

export class EngineUnavailableError extends Error {
  constructor(what: string) {
    super(`${what} is not available yet`);
    this.name = "EngineUnavailableError";
  }
}

const holder = globalThis as typeof globalThis & { __tripDb?: Db };

/** The engine plus one process-wide database handle (kept on globalThis so dev reloads do not leak pools). */
export function getEngine(): { engine: EngineApi; db: Db } {
  const mod = engineModule as unknown as EngineModule;
  if (!mod.engine || typeof mod.createDb !== "function") throw new EngineUnavailableError("The trip engine");
  holder.__tripDb ??= mod.createDb();
  return { engine: mod.engine, db: holder.__tripDb };
}

export async function fetchPlacePhoto(ref: string, w: number): Promise<{ bytes: Uint8Array; contentType: string }> {
  const mod = toolsModule as unknown as ToolsModule;
  if (typeof mod.fetchPlacePhoto !== "function") throw new EngineUnavailableError("The photo service");
  return mod.fetchPlacePhoto(ref, w);
}
