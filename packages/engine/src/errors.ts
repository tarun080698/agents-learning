/** Thrown by reducers for invalid actions. `dispatch` turns it into `{ ok: false, error }` and rolls back. */
export class EngineError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.code = code;
    this.name = "EngineError";
  }
}
