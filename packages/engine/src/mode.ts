/** MOCK_AGENTS=true|false forces the mode; `auto` (default) mocks when ANTHROPIC_API_KEY is empty. */
export function isMock(): boolean {
  const mode = (process.env.MOCK_AGENTS ?? "auto").trim().toLowerCase();
  if (mode === "true" || mode === "1") return true;
  if (mode === "false" || mode === "0") return false;
  return !process.env.ANTHROPIC_API_KEY;
}

type LatLng = { lat: number; lng: number };
/** Measured driving minutes from one point to another, or null when no measurement is available. */
export type TransferMeasure = (from: LatLng, to: LatLng) => Promise<number | null>;

let transferMeasure: TransferMeasure | null = null;

/**
 * Optional services the host process can plug in. The engine itself does no network I/O; the worker passes a
 * routing lookup here so airport transfers use real driving times in real mode.
 */
export function configureEngine(o: { transferMinutes?: TransferMeasure | null }): void {
  if (o.transferMinutes !== undefined) transferMeasure = o.transferMinutes;
}
export const getTransferMeasure = (): TransferMeasure | null => transferMeasure;
