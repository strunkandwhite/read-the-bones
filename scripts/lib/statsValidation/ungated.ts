export interface UngatedFailure {
  sessionDate: string;
  message: string;
}

/**
 * Runs one fold's share of a reported, never-gated measure. A throw is
 * recorded against the session and null returned, so an ungated measure can
 * neither end the run nor change its exit code; gated measures must not use
 * this.
 */
export function tryUngated<T>(
  failures: UngatedFailure[],
  sessionDate: string,
  compute: () => T
): T | null {
  try {
    return compute();
  } catch (error) {
    failures.push({ sessionDate, message: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
