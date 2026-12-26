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
export type KeycapRow = { caps: KeyCapSpec[]; gapAfter?: "cluster" | "section" };
export type KeycapCluster = { rows: KeycapRow[] };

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

// Main alphanumeric block: five rows, each 15u wide including inter-key gaps.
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

const ESC_CAP = cap("Esc", "Escape", [0x1b], 1, "modifier");
const F_GROUPS: KeyCapSpec[][] = [
  [0x70, 0x71, 0x72, 0x73].map((vk) => cap(`F${vk - 0x6f}`, `F${vk - 0x6f}`, [vk])),
  [0x74, 0x75, 0x76, 0x77].map((vk) => cap(`F${vk - 0x6f}`, `F${vk - 0x6f}`, [vk], 1, "modifier")),
  [0x78, 0x79, 0x7a, 0x7b].map((vk) => cap(`F${vk - 0x6f}`, `F${vk - 0x6f}`, [vk])),
];

const NAV_SYS_CAPS = [
  cap("Prt", "Print Screen", [0x2c], 1, "modifier"),
  cap("Scr", "Scroll Lock", [0x91], 1, "modifier"),
  cap("Pau", "Pause", [0x13], 1, "modifier"),
];
const NAV_EDIT_ROWS: KeyCapSpec[][] = [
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
];
const ARROW_UP = cap("↑", "Up Arrow", [0x26], 1, "modifier");
const ARROW_BOTTOM = [
  cap("←", "Left Arrow", [0x25], 1, "modifier"),
  cap("↓", "Down Arrow", [0x28], 1, "modifier"),
  cap("→", "Right Arrow", [0x27], 1, "modifier"),
];

const NUMPAD_TOP = [
  cap("Num", "Num Lock", [0x90], 1, "modifier"),
  cap("/", "Numpad /", [0x6f], 1, "modifier"),
  cap("*", "Numpad *", [0x6a], 1, "modifier"),
  cap("-", "Numpad -", [0x6d], 1, "modifier"),
];
const NUMPAD_LEFT_ROWS: KeyCapSpec[][] = [
  [0x67, 0x68, 0x69].map((vk) => cap(String(vk - 0x60), `Numpad ${vk - 0x60}`, [vk])),
  [0x64, 0x65, 0x66].map((vk) =>
    cap(String(vk - 0x60), `Numpad ${vk - 0x60}`, [vk], 1, "alpha", vk === 0x65)
  ),
  [0x61, 0x62, 0x63].map((vk) => cap(String(vk - 0x60), `Numpad ${vk - 0x60}`, [vk])),
  [cap("0", "Numpad 0", [0x60], 2), cap(".", "Numpad .", [0x6e])],
];
const NUMPAD_PLUS = cap("+", "Numpad +", [0x6b], 1, "modifier");
const NUMPAD_ENTER = cap("Ent", "Numpad Enter", [0x10d], 1, "modifier");

// Full 104-key layout: top function band, main block, nav cluster and numpad.
const FULL_104: KeycapCluster[] = [
  {
    rows: [
      {
        caps: [ESC_CAP, ...F_GROUPS[0], ...F_GROUPS[1], ...F_GROUPS[2], ...NAV_SYS_CAPS],
        gapAfter: "section",
      },
      { caps: MAIN_ROWS[0], gapAfter: "cluster" },
      ...NAV_EDIT_ROWS.map((caps, index): KeycapRow => ({
        caps,
        gapAfter: index === 0 ? undefined : "cluster",
      })),
      ...[0, 1].map((index): KeycapRow => ({
        caps: [...MAIN_ROWS[index + 1], ...(index === 0 ? [NUMPAD_PLUS] : [NUMPAD_ENTER])],
        gapAfter: "cluster",
      })),
      { caps: [...MAIN_ROWS[3], ...NUMPAD_LEFT_ROWS[2]], gapAfter: "cluster" },
      { caps: [...MAIN_ROWS[4], ...NUMPAD_LEFT_ROWS[3]] },
    ],
  },
  {
    rows: [{ caps: [ARROW_UP] }],
  },
  {
    rows: [{ caps: ARROW_BOTTOM }],
  },
];

// TKL 87-key layout: function band and navigation cluster without the numpad.
const TKL_87: KeycapCluster[] = [
  {
    rows: [
      {
        caps: [ESC_CAP, ...F_GROUPS[0], ...F_GROUPS[1], ...F_GROUPS[2], ...NAV_SYS_CAPS],
        gapAfter: "section",
      },
      { caps: MAIN_ROWS[0], gapAfter: "cluster" },
      ...NAV_EDIT_ROWS.map((caps): KeycapRow => ({ caps, gapAfter: "cluster" })),
      ...MAIN_ROWS.slice(1).map((caps): KeycapRow => ({ caps, gapAfter: "cluster" })),
    ],
  },
  { rows: [{ caps: [ARROW_UP] }] },
  { rows: [{ caps: ARROW_BOTTOM }] },
];

// Compact 60% layout: main alphanumeric block only.
const COMPACT_60: KeycapCluster[] = [{ rows: MAIN_ROWS.map((caps): KeycapRow => ({ caps })) }];

const LAYOUT_CLUSTERS: Record<KeyboardLayout, KeycapCluster[]> = {
  "104": FULL_104,
  "87": TKL_87,
  "60": COMPACT_60,
};

const ALL_SPECS: KeyCapSpec[] = [
  ESC_CAP,
  ...F_GROUPS.flat(),
  ...MAIN_ROWS.flat(),
  ...NAV_SYS_CAPS,
  ...NAV_EDIT_ROWS.flat(),
  ARROW_UP,
  ...ARROW_BOTTOM,
  ...NUMPAD_TOP,
  ...NUMPAD_LEFT_ROWS.flat(),
  NUMPAD_PLUS,
  NUMPAD_ENTER,
];

const VK_TO_SPEC = new Map<number, KeyCapSpec>();
for (const spec of ALL_SPECS) {
  for (const vk of spec.vks) {
    VK_TO_SPEC.set(vk, spec);
  }
}

/** Clusters of keycap rows to render for the selected physical layout. */
export function keycapClusters(layout: KeyboardLayout): KeycapCluster[] {
  return LAYOUT_CLUSTERS[layout];
}

/** Flat keycap list for the selected physical layout. */
export function keycapLayout(layout: KeyboardLayout): KeyCapSpec[] {
  return LAYOUT_CLUSTERS[layout].flatMap((cluster) => cluster.rows.flatMap((row) => row.caps));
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
