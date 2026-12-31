import { describe, expect, it } from "vitest";
import {
  filterApplications,
  matchesApplicationSource,
  type ApplicationUninstallCandidate,
} from "./applications";

describe("application inventory filters", () => {
  it.each(["winget", "steam", "scoop", "chocolatey"] as const)(
    "matches %s even after registry deduplication",
    (source) => {
      const sourceIdentities = [
        { source: "windowsRegistry" as const, identifier: "registry" },
        { source, identifier: "package" },
        { source, identifier: "alias" },
      ];
      const candidate = { sourceIdentities } as ApplicationUninstallCandidate;
      expect(filterApplications([candidate], { source, query: "", publisher: null })).toEqual([
        candidate,
      ]);
      expect(matchesApplicationSource(sourceIdentities, "registry")).toBe(true);
      expect(matchesApplicationSource(sourceIdentities, "packages")).toBe(true);
      expect(matchesApplicationSource(sourceIdentities, "store")).toBe(false);
      expect(
        matchesApplicationSource(sourceIdentities, source === "steam" ? "winget" : "steam")
      ).toBe(false);
    }
  );
});
