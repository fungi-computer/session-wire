import type { SessionCapabilities } from "./capabilities.js";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { ShiitakeError } from "./errors.js";
import type { ExtensionStatusV0, Json } from "./extensions.js";
import type { ModelPreference } from "./model-preference.js";
import type {
  CommandSettlement,
  AbortCommand,
  Accepted,
  BranchCommand,
  OperatorCommand,
  TitleCommand,
  CancelCommand,
  SendNowCommand,
  CancelResult,
  ForkCommand,
  ForkedSession,
  CompactCommand,
  PromptCommand,
  PromptDelivery,
  ReadOptions,
  SessionCommand,
  SessionFrame,
  SessionSnapshot,
  SessionPendingPrompt,
  LaterSessionSummaryPage,
  SubscribeOptions,
  WatchOptions,
} from "./client.js";
/** Effect-native race-safe watch result. */
export type SessionEffectWatch = Readonly<{
  /** Race-safe durable baseline. */
  snapshot: SessionSnapshot;
  /** Live frames after the baseline boundary. */
  changes: Stream.Stream<SessionFrame, ShiitakeError>;
  /** Effect finalizer for the live observation. */
  close: Effect.Effect<void, ShiitakeError>;
}>;

/** Effect-native addressable Session handle. */
export type SessionEffectCommandHandler = {
  /** Accept one durable prompt command. */
  (
    input: PromptCommand | CompactCommand,
  ): Effect.Effect<Accepted, ShiitakeError>;
  /** Cancel one accepted command, or report that it is too late. */
  (
    input: CancelCommand | SendNowCommand,
  ): Effect.Effect<CancelResult, ShiitakeError>;
  /** Abort the active run, select a lineage leaf, or record an operator line. */
  (
    input: AbortCommand | BranchCommand | OperatorCommand | TitleCommand,
  ): Effect.Effect<undefined, ShiitakeError>;
  /** Fork one complete entry lineage into a new Session. */
  (input: ForkCommand): Effect.Effect<ForkedSession, ShiitakeError>;
  /** Execute an already-decoded command union. */
  (
    input: SessionCommand,
  ): Effect.Effect<
    Accepted | CancelResult | ForkedSession | undefined,
    ShiitakeError
  >;
};

/** Delivery intent and an optional private retry key for Effect-native sending. */
export type SessionEffectSendOptions = Readonly<{
  /** Images retained alongside text in the accepted user message. */
  images?: PromptCommand["images"];
  delivery?: PromptDelivery;
  requestId?: string;
}>;

/** Effect-native addressable Session handle. */
export type SessionEffect = Readonly<{
  /** Execute one retained type-discriminated Session command. */
  command: SessionEffectCommandHandler;
  /** Resolve admission or durably fence a request that has not been admitted. */
  withdraw: (
    requestId: string,
  ) => Effect.Effect<import("./client.js").WithdrawResult, ShiitakeError>;
  /** Cancel the running turn and all queued prompts, retaining their text. */
  abort: Effect.Effect<void, ShiitakeError>;
  /** Send text with one generated or explicitly supplied request identity. */
  send: (
    text: string,
    options?: SessionEffectSendOptions,
  ) => Effect.Effect<Accepted, ShiitakeError>;
  /** Cancel exactly the accepted work named by its owner-issued identity. */
  cancel: (input: {
    commandId: string;
    onlyIfPending?: boolean;
  }) => Effect.Effect<CancelResult, ShiitakeError>;
  /** Newest pending prompt scoped by the host's bound identity. */
  latestPending: Effect.Effect<SessionPendingPrompt | null, ShiitakeError>;
  /** Address one rostered extension's Session-scope commands. */
  extension: (extensionId: string) => SessionEffectExtension;
  /** Lineage-local selection used when the next run acquires its model. */
  modelPreference: Readonly<{
    /** Read the saved override; null selects the Agent default. */
    read: Effect.Effect<ModelPreference | null, ShiitakeError>;
    /** Resolve the next run's model without starting inference or saving an override. */
    effective: Effect.Effect<ModelPreference | null, ShiitakeError>;
    /** Save an override without starting a provider call. */
    set: (
      preference: ModelPreference | null,
    ) => Effect.Effect<void, ShiitakeError>;
  }>;
  /** Read a bounded durable baseline. */
  read: (input?: ReadOptions) => Effect.Effect<SessionSnapshot, ShiitakeError>;
  /** Exact command facts; timeout releases observation without cancelling work. */
  readSettlement: (
    commandId: string,
    timeoutMs?: number,
  ) => Effect.Effect<CommandSettlement | undefined, ShiitakeError>;
  /** Subscribe to strict-after replay and live frames. */
  subscribe: (
    input: SubscribeOptions,
  ) => Stream.Stream<SessionFrame, ShiitakeError>;
  /** Open a race-safe baseline plus live changes resource. */
  watch: (
    input?: WatchOptions,
  ) => Effect.Effect<SessionEffectWatch, ShiitakeError>;
}>;

/** Effect-native Session-scope extension commands. */
export type SessionEffectExtension = Readonly<{
  /** Run one command with its encoded input; succeeds with the encoded output. */
  call: (
    command: string,
    input: Json,
    caller?: import("./extensions.js").ExtensionCommandCallerV0,
  ) => Effect.Effect<Json, ShiitakeError>;
}>;

/** Effect-native Agent-scope extension controls. */
export type SessionEffectAgentExtensions = Readonly<{
  /** Every rostered extension and whether it is running. */
  list: Effect.Effect<readonly ExtensionStatusV0[], ShiitakeError>;
  /** Resume a stopped extension; it replays its settled backlog once. */
  resume: (
    extensionId: string,
  ) => Effect.Effect<ExtensionStatusV0, ShiitakeError>;
  /** Run one Agent-scope command with its encoded input. */
  call: (
    extensionId: string,
    command: string,
    input: Json,
  ) => Effect.Effect<Json, ShiitakeError>;
}>;

/** Effect-native durable harness. */
export type SessionAgentEffect = Readonly<{
  /** Discover the deployed engine’s supported operations. */
  capabilities: Effect.Effect<SessionCapabilities, ShiitakeError>;
  /** Return the Session identity reserved for this request ID. */
  createSession: (requestId: string) => Effect.Effect<string, ShiitakeError>;
  /** Permanently delete one idle Session; false when it does not exist. */
  deleteSession: (sessionId: string) => Effect.Effect<boolean, ShiitakeError>;
  /** Read one bounded page of existing conversations through the store owner. */
  listSessions: (
    after?: string,
  ) => Effect.Effect<LaterSessionSummaryPage, ShiitakeError>;
  /** List, resume and call rostered extensions. */
  extensions: SessionEffectAgentExtensions;
  /** Address a session without performing I/O. */
  session: (sessionId: string) => SessionEffect;
  /** Effect finalizer for the owned harness. */
  close: Effect.Effect<void, ShiitakeError>;
}>;
