import { invokeCommand } from "../../base";
import type { FileAssociationStatus } from "./types";

export function mdAssociationStatus(): Promise<FileAssociationStatus> {
  return invokeCommand<Record<string, never>, FileAssociationStatus>("md_association_status", {});
}

export function mdAssociationSet(enabled: boolean): Promise<FileAssociationStatus> {
  return invokeCommand<{ enabled: boolean }, FileAssociationStatus>("md_association_set", {
    enabled,
  });
}

export function mdAssociationAssociate(): Promise<FileAssociationStatus> {
  return invokeCommand<Record<string, never>, FileAssociationStatus>(
    "md_association_associate",
    {}
  );
}
