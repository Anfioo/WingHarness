import type { KeyboardLayout } from "@/commands";

// A0 stub. F1 fills in the 104/87/60 keycap geometry and ranking helpers.
export type KeyRole = "alpha" | "modifier";
export type KeyCapSpec = {
  label: string;
  fullName: string;
  vks: number[];
  units: number;
  role: KeyRole;
  homing: boolean;
};

export function keycapLayout(layout: KeyboardLayout): KeyCapSpec[] {
  void layout;
  return [];
}

export function findKeycapForVk(vk: number, layout: KeyboardLayout): KeyCapSpec | null {
  void vk;
  void layout;
  return null;
}

export function canonicalEntryForVk(vk: number): { canonicalVk: number; label: string } {
  return { canonicalVk: vk, label: String(vk) };
}

export function buildTopKeyRanking(
  keyMap: Record<string, number>,
  limit = 10
): { canonicalVk: number; label: string; count: number }[] {
  void keyMap;
  void limit;
  return [];
}
