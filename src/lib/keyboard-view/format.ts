/** Group an integer with commas, e.g. 12345 -> "12,345". */
export function formatThousands(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** Compact count for keycap labels: 0 -> "0", 1200 -> "1.2k", 1200000 -> "1.2M". */
export function formatCompactCount(value: number): string {
  if (value < 1000) return String(Math.round(value));
  const units = [
    { limit: 1e12, suffix: "T" },
    { limit: 1e9, suffix: "B" },
    { limit: 1e6, suffix: "M" },
    { limit: 1e3, suffix: "k" },
  ];
  for (const unit of units) {
    if (value >= unit.limit) {
      return `${(value / unit.limit).toFixed(1).replace(/\.0$/, "")}${unit.suffix}`;
    }
  }
  return String(Math.round(value));
}

/** Convert mouse travel in pixels to meters at 96 DPI, rounded to two decimals. */
export function formatMouseMeters(pixels: number): string {
  return ((pixels * 0.0254) / 96).toFixed(2);
}
