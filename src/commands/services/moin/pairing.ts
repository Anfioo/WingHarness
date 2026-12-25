import { invokeCommand } from "../../base";

export type MoinPairRequest = {
  id: string;
  origin: string;
  browser: string;
  extensionId: string;
  version: string;
  verified: boolean;
};

export const MOIN_PAIR_REQUEST_EVENT = "moin:pair-request";

export const moinPairDecision = (id: string, allow: boolean) =>
  invokeCommand<{ id: string; allow: boolean }, void>("moin_pair_decision", { id, allow });

export const moinPendingPairs = () =>
  invokeCommand<object, MoinPairRequest[]>("moin_pending_pairs", {});
