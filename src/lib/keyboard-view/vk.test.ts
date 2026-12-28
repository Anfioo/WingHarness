import { describe, expect, it } from "vitest";
import { statsVkFromKeyEvent } from "./vk";

describe("statsVkFromKeyEvent", () => {
  it("maps letters, digits and punctuation from keyCode", () => {
    expect(statsVkFromKeyEvent({ code: "KeyA", keyCode: 65 })).toBe(0x41);
    expect(statsVkFromKeyEvent({ code: "Digit1", keyCode: 49 })).toBe(0x31);
    expect(statsVkFromKeyEvent({ code: "Semicolon", keyCode: 186 })).toBe(0xba);
    expect(statsVkFromKeyEvent({ code: "Space", keyCode: 32 })).toBe(0x20);
    expect(statsVkFromKeyEvent({ code: "Numpad0", keyCode: 96 })).toBe(0x60);
    expect(statsVkFromKeyEvent({ code: "F5", keyCode: 116 })).toBe(0x74);
  });

  it("normalizes Numpad Enter to the synthetic extended VK", () => {
    expect(statsVkFromKeyEvent({ code: "NumpadEnter", keyCode: 13, location: 3 })).toBe(0x10d);
    expect(statsVkFromKeyEvent({ keyCode: 13, location: 3 })).toBe(0x10d);
    expect(statsVkFromKeyEvent({ code: "Enter", keyCode: 13, location: 0 })).toBe(0x0d);
  });

  it("distinguishes left and right modifiers", () => {
    expect(statsVkFromKeyEvent({ code: "ShiftLeft", keyCode: 16, location: 1 })).toBe(0xa0);
    expect(statsVkFromKeyEvent({ code: "ShiftRight", keyCode: 16, location: 2 })).toBe(0xa1);
    expect(statsVkFromKeyEvent({ code: "ControlRight", keyCode: 17, location: 2 })).toBe(0xa3);
    expect(statsVkFromKeyEvent({ code: "AltLeft", keyCode: 18, location: 1 })).toBe(0xa4);
    expect(statsVkFromKeyEvent({ code: "MetaRight", keyCode: 92, location: 2 })).toBe(0x5c);
    expect(statsVkFromKeyEvent({ keyCode: 16, location: 2 })).toBe(0xa1);
    expect(statsVkFromKeyEvent({ keyCode: 18, location: 1 })).toBe(0xa4);
  });

  it("ignores events without a usable virtual key", () => {
    expect(statsVkFromKeyEvent({ keyCode: 0 })).toBeNull();
    expect(statsVkFromKeyEvent({ keyCode: 229 })).toBeNull();
    expect(statsVkFromKeyEvent({ keyCode: 300 })).toBeNull();
    expect(statsVkFromKeyEvent({})).toBeNull();
  });
});
