export * from "./extension-contract.js";
/** JSON data carried by extension commands and projections. */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | Readonly<{ [key: string]: Json }>;

/** Host-admitted Agent and Session identity for an extension command. */
export type ExtensionCommandCallerV0 = Readonly<{
  agentId: string;
  sessionId: string;
}>;

/** Observed lifecycle state of one installed extension. */
export type ExtensionStatusV0 = Readonly<{
  id: string;
  version: string;
  /** The extension's core-derived revision. */
  revision: string;
  status: "running" | "stopped";
  reason: string | null;
  stoppedAt: number | null;
}>;

/** One extension's encoded slot in a Session snapshot or frame. */
export type ExtensionSlotV0 =
  | Readonly<{
      status: "running";
      /** The extension's core-derived revision. */
      revision: string;
      /** Encoded projection value, or null when the extension has none. */
      value: Json;
      /** The extension's advertised command catalog, when it has one. */
      catalog?: Json;
    }>
  | Readonly<{
      status: "stopped";
      /** The extension's core-derived revision. */
      revision: string;
      reason: string;
    }>;
