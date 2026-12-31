// Minimal Kubernetes resource.Quantity helpers for the sizing sliders.
// Only the units the platform actually emits are supported (m for CPU,
// binary suffixes for memory) — not the full Quantity grammar.

const MEMORY_UNITS: Record<string, number> = {
  Ki: 1024 ** 1,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  k: 1000 ** 1,
  K: 1000 ** 1,
  M: 1000 ** 2,
  G: 1000 ** 3,
  T: 1000 ** 4,
  P: 1000 ** 5,
};

/** Parses a CPU quantity ("500m", "2", "1k") into millicores. */
export function parseCpu(q: string): number {
  const s = q.trim();
  if (s.endsWith('m')) return Math.round(Number(s.slice(0, -1)));
  // The server canonicalizes 1000 cores to "1k".
  if (s.endsWith('k')) return Math.round(Number(s.slice(0, -1)) * 1_000_000);
  return Math.round(Number(s) * 1000);
}

/** Formats millicores back into a quantity ("1500" -> "1500m", "2000" -> "2"). */
export function formatCpu(milli: number): string {
  return milli % 1000 === 0 ? String(milli / 1000) : `${milli}m`;
}

/** Renders millicores for display ("1500" -> "1.5"). */
export function displayCpu(milli: number): string {
  return String(milli / 1000);
}

/** Parses a memory quantity ("512Mi", "2Gi", "1073741824") into bytes. */
export function parseMemory(q: string): number {
  const s = q.trim();
  const match = /^([0-9.]+)([A-Za-z]*)$/.exec(s);
  if (!match) return NaN;
  const [, num, unit] = match;
  return Math.round(Number(num) * (unit ? (MEMORY_UNITS[unit] ?? NaN) : 1));
}

/** Formats bytes into the tightest exact binary suffix, else plain bytes. Never rounds. */
export function formatMemory(bytes: number): string {
  if (bytes % MEMORY_UNITS.Gi === 0) return `${bytes / MEMORY_UNITS.Gi}Gi`;
  if (bytes % MEMORY_UNITS.Mi === 0) return `${bytes / MEMORY_UNITS.Mi}Mi`;
  if (bytes % MEMORY_UNITS.Ki === 0) return `${bytes / MEMORY_UNITS.Ki}Ki`;
  return String(bytes);
}

/** Renders bytes for display in Gi with one decimal ("1610612736" -> "1.5 Gi"),
 * in a smaller unit when that would read 0 ("32 Mi"). */
export function displayMemory(bytes: number): string {
  const tenths = (unit: string) => Math.round((bytes / MEMORY_UNITS[unit]!) * 10) / 10;
  const unit = !bytes || tenths('Gi') ? 'Gi' : tenths('Mi') ? 'Mi' : 'Ki';
  return `${tenths(unit)} ${unit}`;
}

/** A volume in a sentence: "home-marc (10 Gi)". */
export function volumeLabel({ name, size }: { name: string; size?: string }): string {
  return size ? `${name} (${showQuantity(size, parseMemory, displayMemory)})` : name;
}

/** A sizing in a line: "2 vCPU, 4 Gi", without the amounts it leaves out. */
export function showSizing({ cpu, memory }: { cpu?: string; memory?: string }): string {
  return [
    cpu && showQuantity(cpu, parseCpu, (n) => `${displayCpu(n)} vCPU`),
    memory && showQuantity(memory, parseMemory, displayMemory),
  ]
    .filter(Boolean)
    .join(', ');
}

/** A quantity the parser does not know is shown as the server wrote it. */
export function showQuantity(
  q: string,
  parse: (q: string) => number,
  display: (n: number) => string,
): string {
  const n = parse(q);
  return Number.isNaN(n) ? q : display(n);
}
