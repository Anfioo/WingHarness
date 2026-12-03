import { describe, expect, it } from "vitest";
import type { Connection, ProcessRow } from "@/commands";
import {
  connectionEndpoint,
  connectionKey,
  connectionStats,
  filterConnections,
  type ConnectionRow,
} from "./connection-rows";

function placeholder(localPort: number): ConnectionRow {
  return {
    protocol: "tcp",
    ipv6: false,
    localAddress: "",
    localPort,
    remoteAddress: null,
    remotePort: null,
    state: null,
    pid: 0,
    placeholder: true,
  };
}

function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    protocol: "tcp",
    ipv6: false,
    localAddress: "127.0.0.1",
    localPort: 5000,
    remoteAddress: "1.2.3.4",
    remotePort: 443,
    state: "established",
    pid: 42,
    ...overrides,
  };
}

function process(name: string, description: string | null = null): ProcessRow {
  return { name, description } as ProcessRow;
}

describe("connectionEndpoint", () => {
  it("brackets IPv6 addresses and omits a missing port", () => {
    expect(connectionEndpoint("127.0.0.1", 80, false)).toBe("127.0.0.1:80");
    expect(connectionEndpoint("::1", 80, true)).toBe("[::1]:80");
    expect(connectionEndpoint("0.0.0.0", null, false)).toBe("0.0.0.0");
  });
});

describe("connectionKey", () => {
  it("separates endpoints of different PIDs", () => {
    expect(connectionKey(connection())).toBe("tcp|127.0.0.1|5000|1.2.3.4|443|42");
    expect(connectionKey(connection({ remoteAddress: null, remotePort: null }))).toBe(
      "tcp|127.0.0.1|5000|||42"
    );
  });

  it("keeps placeholder keys distinct from real and other placeholder rows", () => {
    const real = connection({
      localAddress: "",
      localPort: 3000,
      remoteAddress: null,
      remotePort: null,
      state: null,
      pid: 0,
    });
    expect(connectionKey(placeholder(3000))).not.toBe(connectionKey(real));
    expect(connectionKey(placeholder(3000))).not.toBe(connectionKey(placeholder(5173)));
  });
});

describe("filterConnections", () => {
  const processes = new Map<number, ProcessRow>([
    [42, process("browser.exe", "Web browser")],
    [7, process("dns.exe")],
  ]);
  const listening = connection({ state: "listen", remoteAddress: null, remotePort: null });
  const browser = connection();
  const udp = connection({
    protocol: "udp",
    state: null,
    localAddress: "0.0.0.0",
    localPort: 53,
    remoteAddress: null,
    remotePort: null,
    pid: 7,
  });
  const dns = connection({
    localAddress: "10.0.0.5",
    localPort: 8080,
    remoteAddress: "8.8.8.8",
    remotePort: 53,
    pid: 7,
  });
  const connections = [listening, browser, udp, dns];

  it("keeps everything for the all filter and a blank query", () => {
    expect(filterConnections(connections, "all", " ", processes)).toHaveLength(4);
  });

  it("filters by state and protocol", () => {
    expect(filterConnections(connections, "listen", "", processes)).toEqual([listening]);
    expect(filterConnections(connections, "established", "", processes)).toEqual([browser, dns]);
    expect(filterConnections(connections, "udp", "", processes)).toEqual([udp]);
  });

  it("matches a numeric query against ports and PIDs exactly", () => {
    expect(filterConnections(connections, "all", "8080", processes)).toEqual([dns]);
    expect(filterConnections(connections, "all", "443", processes)).toEqual([browser]);
    expect(filterConnections(connections, "all", "7", processes)).toEqual([udp, dns]);
    // A prefix of a port is not an exact port match.
    expect(filterConnections(connections, "all", "44", processes)).toEqual([]);
  });

  it("matches text against addresses, process names and descriptions", () => {
    expect(filterConnections(connections, "all", "1.2.3", processes)).toEqual([browser]);
    expect(filterConnections(connections, "all", "10.0.0", processes)).toEqual([dns]);
    expect(filterConnections(connections, "all", "BROWSER", processes)).toEqual([
      listening,
      browser,
    ]);
    expect(filterConnections(connections, "all", "web", processes)).toEqual([listening, browser]);
    expect(filterConnections(connections, "all", "missing", processes)).toEqual([]);
  });
});

describe("pinned filter", () => {
  const processes = new Map<number, ProcessRow>([
    [42, process("browser.exe", "Web browser")],
    [7, process("dns.exe")],
  ]);
  const listening = connection({ state: "listen", remoteAddress: null, remotePort: null });
  const browser = connection();
  const udp = connection({
    protocol: "udp",
    state: null,
    localAddress: "0.0.0.0",
    localPort: 8080,
    remoteAddress: null,
    remotePort: null,
    pid: 7,
  });
  const dns = connection({
    localAddress: "10.0.0.5",
    localPort: 8080,
    remoteAddress: "8.8.8.8",
    remotePort: 53,
    pid: 7,
  });
  const connections = [listening, browser, udp, dns];
  const pinnedPorts = [8080, 3000, 5173];

  it("matches TCP and UDP rows by local port and adds placeholders for the rest", () => {
    expect(filterConnections(connections, "pinned", "", processes, pinnedPorts)).toEqual([
      udp,
      dns,
      placeholder(3000),
      placeholder(5173),
    ]);
  });

  it("matches a digits-only query against placeholder ports", () => {
    expect(filterConnections(connections, "pinned", "3000", processes, pinnedPorts)).toEqual([
      placeholder(3000),
    ]);
    expect(filterConnections(connections, "pinned", "8080", processes, pinnedPorts)).toEqual([
      udp,
      dns,
    ]);
    expect(filterConnections(connections, "pinned", "443", processes, pinnedPorts)).toEqual([]);
  });

  it("excludes placeholders for a non-numeric query", () => {
    expect(filterConnections(connections, "pinned", "missing", processes, pinnedPorts)).toEqual([]);
    // Real rows still match text as usual.
    expect(filterConnections(connections, "pinned", "dns", processes, pinnedPorts)).toEqual([
      udp,
      dns,
    ]);
  });

  it("adds no placeholders for other filters or an empty pinned list", () => {
    expect(filterConnections(connections, "all", "", processes, pinnedPorts)).toHaveLength(4);
    expect(filterConnections(connections, "pinned", "", processes)).toEqual([]);
  });
});

describe("connectionStats", () => {
  it("counts over the full list, not the filtered rows", () => {
    const stats = connectionStats([
      connection({ state: "listen" }),
      connection(),
      connection({ protocol: "udp", state: null }),
    ]);
    expect(stats).toEqual({ listening: 1, established: 1, udp: 1, total: 3 });
  });
});
