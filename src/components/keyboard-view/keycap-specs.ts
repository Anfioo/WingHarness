import type { KeyboardLayout } from "@/commands";

export type KeyRole = "alpha" | "modifier";
export type KeyCapSpec = {
  label: string;
  fullName: string;
  vks: number[];
  units: number;
  role: KeyRole;
  homing: boolean;
};

export type MainCluster = {
  kind: "main";
  /** `[Esc, F1..F12]`; null for the 60% layout, which has no function row. */
  functionRow: KeyCapSpec[] | null;
  rows: KeyCapSpec[][];
};

export type NavCluster = {
  kind: "nav";
  systemRow: KeyCapSpec[];
  editRows: KeyCapSpec[][];
  /** Arrow rows keep their empty corner slots so the inverted-T stays aligned. */
  arrowUpRow: Array<KeyCapSpec | null>;
  arrowBottomRow: Array<KeyCapSpec | null>;
};

export type NumpadCluster = {
  kind: "numpad";
  topRow: KeyCapSpec[];
  leftRows: KeyCapSpec[][];
  /** The two 2-row-tall keys on the right edge (`+` and `Ent`). */
  rightKeys: KeyCapSpec[];
};

export type KeycapCluster = MainCluster | NavCluster | NumpadCluster;

function cap(
  label: string,
  fullName: string,
  vks: number[],
  units = 1,
  role: KeyRole = "alpha",
  homing = false
): KeyCapSpec {
  return { label, fullName, vks, units, role, homing };
}

const ESC_CAP = cap("Esc", "Escape", [0x1b], 1, "modifier");
const F_GROUPS: KeyCapSpec[][] = [
  [0x70, 0x71, 0x72, 0x73].map((vk) => cap(`F${vk - 0x6f}`, `F${vk - 0x6f}`, [vk])),
  [0x74, 0x75, 0x76, 0x77].map((vk) => cap(`F${vk - 0x6f}`, `F${vk - 0x6f}`, [vk], 1, "modifier")),
  [0x78, 0x79, 0x7a, 0x7b].map((vk) => cap(`F${vk - 0x6f}`, `F${vk - 0x6f}`, [vk])),
];
const FUNCTION_ROW: KeyCapSpec[] = [ESC_CAP, ...F_GROUPS.flat()];

// Main alphanumeric block: five rows, each 15u wide.
const MAIN_ROWS: KeyCapSpec[][] = [
  [
    cap("`", "Backquote", [0xc0]),
    cap("1", "1", [0x31]),
    cap("2", "2", [0x32]),
    cap("3", "3", [0x33]),
    cap("4", "4", [0x34]),
    cap("5", "5", [0x35]),
    cap("6", "6", [0x36]),
    cap("7", "7", [0x37]),
    cap("8", "8", [0x38]),
    cap("9", "9", [0x39]),
    cap("0", "0", [0x30]),
    cap("-", "Minus", [0xbd]),
    cap("=", "Equals", [0xbb]),
    cap("Bksp", "Backspace", [0x08], 2, "modifier"),
  ],
  [
    cap("Tab", "Tab", [0x09], 1.5, "modifier"),
    cap("Q", "Q", [0x51]),
    cap("W", "W", [0x57]),
    cap("E", "E", [0x45]),
    cap("R", "R", [0x52]),
    cap("T", "T", [0x54]),
    cap("Y", "Y", [0x59]),
    cap("U", "U", [0x55]),
    cap("I", "I", [0x49]),
    cap("O", "O", [0x4f]),
    cap("P", "P", [0x50]),
    cap("[", "Left Bracket", [0xdb]),
    cap("]", "Right Bracket", [0xdd]),
    cap("\\", "Backslash", [0xdc], 1.5, "modifier"),
  ],
  [
    cap("Caps", "Caps Lock", [0x14], 1.75, "modifier"),
    cap("A", "A", [0x41]),
    cap("S", "S", [0x53]),
    cap("D", "D", [0x44]),
    cap("F", "F", [0x46], 1, "alpha", true),
    cap("G", "G", [0x47]),
    cap("H", "H", [0x48]),
    cap("J", "J", [0x4a], 1, "alpha", true),
    cap("K", "K", [0x4b]),
    cap("L", "L", [0x4c]),
    cap(";", "Semicolon", [0xba]),
    cap("'", "Quote", [0xde]),
    cap("Enter", "Enter", [0x0d], 2.25, "modifier"),
  ],
  [
    cap("Shift", "Left Shift", [0xa0, 0x10], 2.25, "modifier"),
    cap("Z", "Z", [0x5a]),
    cap("X", "X", [0x58]),
    cap("C", "C", [0x43]),
    cap("V", "V", [0x56]),
    cap("B", "B", [0x42]),
    cap("N", "N", [0x4e]),
    cap("M", "M", [0x4d]),
    cap(",", "Comma", [0xbc]),
    cap(".", "Period", [0xbe]),
    cap("/", "Slash", [0xbf]),
    cap("Shift", "Right Shift", [0xa1], 2.75, "modifier"),
  ],
  [
    cap("Ctrl", "Left Ctrl", [0xa2, 0x11], 1.25, "modifier"),
    cap("Win", "Left Win", [0x5b], 1.25, "modifier"),
    cap("Alt", "Left Alt", [0xa4, 0x12], 1.25, "modifier"),
    cap("Space", "Space", [0x20], 6.25),
    cap("Alt", "Right Alt", [0xa5], 1.25, "modifier"),
    cap("Win", "Right Win", [0x5c], 1.25, "modifier"),
    cap("Menu", "Menu", [0x5d], 1.25, "modifier"),
    cap("Ctrl", "Right Ctrl", [0xa3], 1.25, "modifier"),
  ],
];

// Navigation cluster (3u): system row, editing keys and the inverted-T arrows.
const NAV_CLUSTER: NavCluster = {
  kind: "nav",
  systemRow: [
    cap("Prt", "Print Screen", [0x2c], 1, "modifier"),
    cap("Scr", "Scroll Lock", [0x91], 1, "modifier"),
    cap("Pau", "Pause", [0x13], 1, "modifier"),
  ],
  editRows: [
    [
      cap("Ins", "Insert", [0x2d], 1, "modifier"),
      cap("Home", "Home", [0x24], 1, "modifier"),
      cap("PgUp", "Page Up", [0x21], 1, "modifier"),
    ],
    [
      cap("Del", "Delete", [0x2e], 1, "modifier"),
      cap("End", "End", [0x23], 1, "modifier"),
      cap("PgDn", "Page Down", [0x22], 1, "modifier"),
    ],
  ],
  arrowUpRow: [null, cap("↑", "Up Arrow", [0x26], 1, "modifier"), null],
  arrowBottomRow: [
    cap("←", "Left Arrow", [0x25], 1, "modifier"),
    cap("↓", "Down Arrow", [0x28], 1, "modifier"),
    cap("→", "Right Arrow", [0x27], 1, "modifier"),
  ],
};

// Numpad cluster (4u): top operator row, 3-column digit block and tall +/Enter keys.
const NUMPAD_CLUSTER: NumpadCluster = {
  kind: "numpad",
  topRow: [
    cap("Num", "Num Lock", [0x90], 1, "modifier"),
    cap("/", "Numpad /", [0x6f], 1, "modifier"),
    cap("*", "Numpad *", [0x6a], 1, "modifier"),
    cap("-", "Numpad -", [0x6d], 1, "modifier"),
  ],
  leftRows: [
    [0x67, 0x68, 0x69].map((vk) => cap(String(vk - 0x60), `Numpad ${vk - 0x60}`, [vk])),
    [0x64, 0x65, 0x66].map((vk) =>
      cap(String(vk - 0x60), `Numpad ${vk - 0x60}`, [vk], 1, "alpha", vk === 0x65)
    ),
    [0x61, 0x62, 0x63].map((vk) => cap(String(vk - 0x60), `Numpad ${vk - 0x60}`, [vk])),
    [cap("0", "Numpad 0", [0x60], 2), cap(".", "Numpad .", [0x6e])],
  ],
  rightKeys: [
    cap("+", "Numpad +", [0x6b], 1, "modifier"),
    cap("Ent", "Numpad Enter", [0x10d], 1, "modifier"),
  ],
};

const LAYOUT_CLUSTERS: Record<KeyboardLayout, KeycapCluster[]> = {
  "104": [
    { kind: "main", functionRow: FUNCTION_ROW, rows: MAIN_ROWS },
    NAV_CLUSTER,
    NUMPAD_CLUSTER,
  ],
  "87": [{ kind: "main", functionRow: FUNCTION_ROW, rows: MAIN_ROWS }, NAV_CLUSTER],
  "60": [{ kind: "main", functionRow: null, rows: MAIN_ROWS }],
};

/** Every keycap spec across all layouts; used for hot-key scaling and peak detection. */
export const ALL_KEYCAP_SPECS: KeyCapSpec[] = [
  ...FUNCTION_ROW,
  ...MAIN_ROWS.flat(),
  ...NAV_CLUSTER.systemRow,
  ...NAV_CLUSTER.editRows.flat(),
  ...NAV_CLUSTER.arrowBottomRow.filter((spec): spec is KeyCapSpec => spec !== null),
  ...NAV_CLUSTER.arrowUpRow.filter((spec): spec is KeyCapSpec => spec !== null),
  ...NUMPAD_CLUSTER.topRow,
  ...NUMPAD_CLUSTER.leftRows.flat(),
  ...NUMPAD_CLUSTER.rightKeys,
];

const VK_TO_SPEC = new Map<number, KeyCapSpec>();
for (const spec of ALL_KEYCAP_SPECS) {
  for (const vk of spec.vks) {
    VK_TO_SPEC.set(vk, spec);
  }
}

/** Clusters of keycap rows to render for the selected physical layout. */
export function keycapClusters(layout: KeyboardLayout): KeycapCluster[] {
  return LAYOUT_CLUSTERS[layout];
}

/** Every keycap spec that appears in one physical layout. */
export function keycapLayout(layout: KeyboardLayout): KeyCapSpec[] {
  const specs: KeyCapSpec[] = [];
  for (const cluster of LAYOUT_CLUSTERS[layout]) {
    if (cluster.kind === "main") {
      if (cluster.functionRow) specs.push(...cluster.functionRow);
      specs.push(...cluster.rows.flat());
    } else if (cluster.kind === "nav") {
      specs.push(...cluster.systemRow, ...cluster.editRows.flat());
      specs.push(...cluster.arrowUpRow.filter((spec): spec is KeyCapSpec => spec !== null));
      specs.push(...cluster.arrowBottomRow.filter((spec): spec is KeyCapSpec => spec !== null));
    } else {
      specs.push(...cluster.topRow, ...cluster.leftRows.flat(), ...cluster.rightKeys);
    }
  }
  return specs;
}

/** Find the keycap and its canonical VK for any statistics VK. */
export function findKeycapForVk(vk: number): { spec: KeyCapSpec; canonicalVk: number } | null {
  const spec = VK_TO_SPEC.get(vk);
  return spec ? { spec, canonicalVk: spec.vks[0] } : null;
}

/** Resolve a statistics VK to its canonical entry, preserving unknown VKs. */
export function canonicalEntryForVk(vk: number): {
  canonicalVk: number;
  label: string;
  fullName: string;
} {
  const found = findKeycapForVk(vk);
  if (found) {
    return {
      canonicalVk: found.canonicalVk,
      label: found.spec.label,
      fullName: found.spec.fullName,
    };
  }
  const label = `VK 0x${vk.toString(16).toUpperCase().padStart(2, "0")}`;
  return { canonicalVk: vk, label, fullName: label };
}

/** Merge all VK aliases of each physical key and rank by descending count. */
export function buildTopKeyRanking(
  keyMap: Record<string, number>,
  limit = 10
): Array<{ vk: number; label: string; fullName: string; count: number }> {
  const merged = new Map<number, { label: string; fullName: string; count: number }>();
  for (const [rawVk, rawCount] of Object.entries(keyMap)) {
    const vk = Number(rawVk);
    if (!Number.isInteger(vk) || vk < 0 || !Number.isFinite(rawCount) || rawCount <= 0) continue;
    const entry = canonicalEntryForVk(vk);
    const current = merged.get(entry.canonicalVk);
    merged.set(entry.canonicalVk, {
      label: entry.label,
      fullName: entry.fullName,
      count: (current?.count ?? 0) + Math.round(rawCount),
    });
  }
  return [...merged.entries()]
    .map(([vk, value]) => ({ vk, ...value }))
    .filter((row) => row.count > 0)
    .sort((a, b) => b.count - a.count || a.vk - b.vk)
    .slice(0, limit);
}
