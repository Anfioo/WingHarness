// Pure helpers for the connections tab's favorite local ports.

export const MAX_PINNED_PORTS = 50;
export const DEFAULT_PINNED_PORTS: readonly number[] = [3000, 5173, 5432, 8080, 27017];

/** Valid ports, sorted ascending, unique and capped at the maximum. */
export function normalizePinnedPorts(ports: readonly number[]): number[] {
  const valid = ports.filter((port) => Number.isInteger(port) && port >= 1 && port <= 65_535);
  return [...new Set(valid)].sort((left, right) => left - right).slice(0, MAX_PINNED_PORTS);
}

/** Adds or removes one port, keeping the list normalized. */
export function togglePinnedPort(ports: readonly number[], port: number): number[] {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return normalizePinnedPorts(ports);
  return normalizePinnedPorts(
    ports.includes(port) ? ports.filter((value) => value !== port) : [...ports, port]
  );
}

export function isPinnedPort(ports: readonly number[], port: number): boolean {
  return ports.includes(port);
}
