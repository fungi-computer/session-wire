import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { SessionTerminal } from "./client.js";
/** Exact accepted-work facts independent of the current Session branch or page. */
export type CommandSettlement = Readonly<{
  /** Original Agent sender recorded at acceptance, never the terminal's canceller. */
  acceptedSender: string | null;
  /** Agent that first sent this Session work and receives its reports, if any. */
  delegator: string | null;
  /** Durable terminal and the command that ended the work's opaque metadata. */
  terminal: SessionTerminal;
  /** Last completed assistant text; cancelled work returns no answer. */
  content: string;
  /** Provider-native usage facts, retaining model identity without transcript content. */
  usage: readonly Pick<AssistantMessage, "provider" | "model" | "usage">[];
  /** Distinct tool-call intentions belonging to this exact work. */
  toolCalls: number;
  /**
   * Open items of the Session that now wait on the Agent that sent this work.
   * Child-authored data: summaries inform, only the sender's host checks decide.
   */
  waitingOnYou: readonly Readonly<{
    itemId: string;
    kind: string;
    summary: string;
  }>[];
}>;
