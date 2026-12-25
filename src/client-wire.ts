import { ExtensionAdmissionOriginSchema } from "./origin.js";
import {
  SessionAttentionListSchema,
  AttentionRecipientSchema,
} from "./session-attention.js";
import type { CommandSettlement } from "./settlement.js";
import { PromptImageSchema } from "./client-boundary.js";
// The narrow entry: the package root would load the sandbox compiler (and its
// script parser) into every browser window that only reads a failure event.
import { SandboxFailureEventSchema } from "@fungi.computer/mycelium/sandbox-failure-event";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as Struct from "effect/Struct";

import type {
  Accepted,
  DelegationReceipt,
  Held,
  CancelResult,
  WithdrawResult,
  ForkedSession,
  SessionCompactionMarker,
  SessionCompactionNotice,
  SessionFrame,
  SessionMessage,
  SessionPendingPrompts,
  SessionPendingPrompt,
  SessionProgress,
  SessionSnapshot,
  LaterSessionSummaryPage,
  SessionActivity,
  SessionTerminal,
} from "./client.js";
import { ShiitakeError, ShiitakeErrorWireSchema } from "./errors.js";
import type { ExtensionSlotV0, ExtensionStatusV0, Json } from "./extensions.js";
import { JsonValueSchema } from "./json-value.js";
import { HostMetaSchema } from "./host-meta.js";
import {
  LaterModelMessageSchema,
  StoredPiMessageSchema,
  usage,
} from "./messages.js";
import { knownItems, valueOr } from "./later-release.js";

const ExtensionOriginSchema = ExtensionAdmissionOriginSchema.mapFields(
  ({ extensionId, correlation }) => ({ extensionId, correlation }),
);

const SessionMessageSchema = Schema.Struct({
  requestId: Schema.optionalKey(Schema.String),
  meta: Schema.optionalKey(HostMetaSchema),
  data: Schema.optionalKey(JsonValueSchema),
  origin: Schema.optionalKey(ExtensionOriginSchema),
  id: Schema.String,
  sequence: Schema.Int.check(Schema.isGreaterThan(0)),
  commandId: Schema.NullOr(Schema.String),
  value: StoredPiMessageSchema,
  continues: Schema.optionalKey(Schema.Literal(true)),
}) satisfies Schema.Codec<SessionMessage>;
const SessionCompactionTriggerSchema = Schema.Literals([
  "manual",
  "threshold",
  "overflow",
]);

const runningWorkPhases = [
  "thinking",
  "streaming",
  "running_tool",
  "waiting_on_you",
  "cancelling",
] as const;
const IdleQueueSchema = Schema.Struct({ state: Schema.Literal("idle") });
const QueuedQueueSchema = Schema.Struct({
  state: Schema.Literal("queued"),
  commandId: Schema.NonEmptyString,
  runningWork: Schema.NullOr(
    Schema.Struct({ phase: Schema.Literals(runningWorkPhases) }),
  ),
});
const RunningQueueSchema = Schema.Struct({
  state: Schema.Literal("running"),
  commandId: Schema.NonEmptyString,
});
const SessionActivitySchema = Schema.Struct({
  queue: Schema.Union([IdleQueueSchema, QueuedQueueSchema, RunningQueueSchema]),
  cancellationRequested: Schema.Boolean,
  retry: Schema.NullOr(
    Schema.Struct({
      attempt: Schema.Int.check(Schema.isGreaterThan(0)),
      maxAttempts: Schema.Int.check(Schema.isGreaterThan(0)),
      delayMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      errorMessage: Schema.String,
      scheduledAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      longestWaitMs: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThan(0)),
      ),
    }),
  ),
  activeTool: Schema.NullOr(Schema.String),
  lastModelChoiceSequence: Schema.NullOr(
    Schema.Int.check(Schema.isGreaterThan(0)),
  ),
  compaction: Schema.NullOr(
    Schema.Struct({ trigger: SessionCompactionTriggerSchema }),
  ),
}) satisfies Schema.Codec<SessionActivity>;
const ExtensionRevisionSchema = Schema.String;
const ExtensionSlotSchema: Schema.Codec<ExtensionSlotV0> = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("running"),
    revision: ExtensionRevisionSchema,
    value: JsonValueSchema,
    catalog: Schema.optionalKey(JsonValueSchema),
  }),
  Schema.Struct({
    status: Schema.Literal("stopped"),
    revision: ExtensionRevisionSchema,
    reason: Schema.String,
  }),
]);
const ExtensionSlotsSchema = Schema.Record(Schema.String, ExtensionSlotSchema);
const ExtensionStatusSchema = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  revision: ExtensionRevisionSchema,
  status: Schema.Literals(["running", "stopped"]),
  reason: Schema.NullOr(Schema.String),
  stoppedAt: Schema.NullOr(Schema.Number),
}) satisfies Schema.Codec<ExtensionStatusV0>;

/** Existing terminal wire grammar, shared by exact host settlement facts. */
const terminalOutcomes = [
  "completed",
  "cancelled",
  "failed",
  "interrupted",
] as const;
const SessionTerminalSchema = Schema.Struct({
  commandId: Schema.String,
  outcome: Schema.Literals(terminalOutcomes),
  sequence: Schema.Int.check(Schema.isGreaterThan(0)),
  diagnostic: Schema.NullOr(Schema.String),
  meta: Schema.optionalKey(HostMetaSchema),
}) satisfies Schema.Codec<SessionTerminal>;

const SessionCompactionMarkerSchema = Schema.Struct({
  id: Schema.String,
  sequence: Schema.Int.check(Schema.isGreaterThan(0)),
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  tokensBefore: Schema.NullOr(Schema.Number),
  tokensAfter: Schema.NullOr(Schema.Number),
  trigger: Schema.NullOr(SessionCompactionTriggerSchema),
}) satisfies Schema.Codec<SessionCompactionMarker>;

const SessionCompactionNoticeSchema = Schema.Struct({
  id: Schema.String,
  sequence: Schema.Int.check(Schema.isGreaterThan(0)),
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  trigger: SessionCompactionTriggerSchema,
  result: Schema.Literals([
    "nothing_to_compact",
    "failed",
    "stale",
    "insufficient",
  ]),
  diagnostic: Schema.NullOr(Schema.String),
}) satisfies Schema.Codec<SessionCompactionNotice>;

const ProgressTailSchema = Schema.String.check(
  Schema.makeFilter(
    (value) => new TextEncoder().encode(value).byteLength <= 65_536,
  ),
);

const SessionProgressSchema: Schema.Codec<SessionProgress> = Schema.Struct({
  messageId: Schema.String,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  text: ProgressTailSchema,
  thinking: ProgressTailSchema,
  textOffset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  thinkingOffset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  textTruncated: Schema.Boolean,
  thinkingTruncated: Schema.Boolean,
});

const promptDeliveries = ["steer", "followUp"] as const;
const SessionPendingPromptSchema = Schema.Struct({
  commandId: Schema.String,
  requestId: Schema.String,
  meta: Schema.optionalKey(HostMetaSchema),
  origin: Schema.optionalKey(ExtensionOriginSchema),
  text: Schema.String,
  images: Schema.optionalKey(Schema.Array(PromptImageSchema)),
  delivery: Schema.Literals(promptDeliveries),
}) satisfies Schema.Codec<SessionPendingPrompt>;
const SessionToolOutputSchema = Schema.Struct({
  toolCallId: Schema.String,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  tail: Schema.String.check(
    Schema.makeFilter(
      (tail) =>
        new TextEncoder().encode(tail).byteLength <= 8192 &&
        tail.split("\n").length <= 200,
    ),
  ),
  droppedBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  totalBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const ToolOutputSchema = Schema.Array(SessionToolOutputSchema).check(
  Schema.isMaxLength(4),
);

const SessionPendingPromptsSchema = Schema.Struct({
  total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  prompts: Schema.Array(SessionPendingPromptSchema),
  hasMore: Schema.Boolean,
}) satisfies Schema.Codec<SessionPendingPrompts>;

const SessionContextSchema = Schema.Struct({
  tokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  window: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
});

/** The bounded durable baseline and current live observation facts. */
export const SessionSnapshotSchema = Schema.Struct({
  parent: Schema.optionalKey(AttentionRecipientSchema),
  sessionId: Schema.String,
  cursor: Schema.NullOr(Schema.String),
  hasMore: Schema.Boolean,
  oldestCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  messages: Schema.Array(SessionMessageSchema),
  terminals: Schema.Array(SessionTerminalSchema),
  sandboxFailures: Schema.optionalKey(Schema.Array(SandboxFailureEventSchema)),
  compactions: Schema.optionalKey(Schema.Array(SessionCompactionMarkerSchema)),
  compactionNotices: Schema.optionalKey(
    Schema.Array(SessionCompactionNoticeSchema),
  ),
  pending: SessionPendingPromptsSchema,
  activity: SessionActivitySchema,
  progress: Schema.NullOr(SessionProgressSchema),
  toolOutput: ToolOutputSchema,
  extensions: ExtensionSlotsSchema,
  attention: SessionAttentionListSchema,
  context: Schema.optionalKey(SessionContextSchema),
}) satisfies Schema.Codec<SessionSnapshot>;

const HeartbeatFrameSchema = Schema.Struct({
  kind: Schema.Literal("heartbeat"),
});
const ActivityFrameSchema = Schema.Struct({
  kind: Schema.Literal("activity"),
  activity: SessionActivitySchema,
});
const ToolOutputFrameSchema = Schema.Struct({
  kind: Schema.Literal("tool_output"),
  toolOutput: ToolOutputSchema,
  activity: SessionActivitySchema,
});
const UpdateFrameSchema = Schema.Struct({
  kind: Schema.Literal("update"),
  delivery: Schema.Literals(["replay", "live"]),
  cursor: Schema.NullOr(Schema.String),
  messages: Schema.Array(SessionMessageSchema),
  terminals: Schema.Array(SessionTerminalSchema),
  sandboxFailures: Schema.optionalKey(Schema.Array(SandboxFailureEventSchema)),
  compactions: Schema.optionalKey(Schema.Array(SessionCompactionMarkerSchema)),
  compactionNotices: Schema.optionalKey(
    Schema.Array(SessionCompactionNoticeSchema),
  ),
  pending: SessionPendingPromptsSchema,
  activity: SessionActivitySchema,
  extensions: ExtensionSlotsSchema,
  attention: SessionAttentionListSchema,
  context: Schema.optionalKey(SessionContextSchema),
});
const ProgressFrameSchema = Schema.Struct({
  kind: Schema.Literal("progress"),
  progress: Schema.Struct({
    messageId: Schema.String,
    revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    text: Schema.Struct({
      offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      append: ProgressTailSchema,
    }),
    thinking: Schema.Struct({
      offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      append: ProgressTailSchema,
    }),
  }),
  activity: SessionActivitySchema,
});
const ResetFrameSchema = Schema.Struct({
  kind: Schema.Literal("reset"),
  reason: Schema.Literal("history_unavailable"),
  cursor: Schema.NullOr(Schema.String),
  baseline: SessionSnapshotSchema,
});

/** Every kind this release knows, for the reader below. */
const frameKinds = [
  "heartbeat",
  "activity",
  "tool_output",
  "update",
  "progress",
  "reset",
] satisfies readonly SessionFrame["kind"][];
/** Closed live-frame grammar shared by servers and remote clients. */
export const SessionFrameSchema: Schema.Codec<SessionFrame> = Schema.Union([
  HeartbeatFrameSchema,
  ActivityFrameSchema,
  ToolOutputFrameSchema,
  UpdateFrameSchema,
  ProgressFrameSchema,
  ResetFrameSchema,
]);

// What a client reads. An installed App stays at its release while the host
// moves on, and refusing one answer would close the whole chat. So a field it
// does not know is dropped, and a value it does not know in a fixed list is read
// as below: never as finished, and never as running. The schemas above stay
// closed; they check what a host sends and stores.
const UnknownQueueSchema = Schema.Struct({ state: Schema.Literal("unknown") });
const queueStates: readonly string[] = ["idle", "queued", "running"];
const isCompactionTrigger = Schema.is(SessionCompactionTriggerSchema);
const LaterActivitySchema = SessionActivitySchema.mapFields(
  Struct.assign({
    queue: Schema.Union([
      IdleQueueSchema,
      QueuedQueueSchema.mapFields(
        Struct.assign({
          runningWork: Schema.NullOr(
            Schema.Struct({ phase: valueOr(runningWorkPhases, "thinking") }),
          ),
        }),
      ),
      RunningQueueSchema,
      // Work that is named is accepted and not settled: it waits while the Agent
      // works. Without a name nothing is known, so it is not read as idle.
      Schema.Struct({
        state: Schema.String.check(
          Schema.makeFilter((state) => !queueStates.includes(state)),
        ),
        commandId: Schema.optionalKey(Schema.NonEmptyString),
      }).pipe(
        Schema.decodeTo(Schema.Union([UnknownQueueSchema, QueuedQueueSchema]), {
          decode: SchemaGetter.transform(({ commandId }) =>
            commandId === undefined
              ? { state: "unknown" as const }
              : {
                  state: "queued" as const,
                  commandId,
                  runningWork: { phase: "thinking" as const },
                },
          ),
          encode: SchemaGetter.transform((queue) => queue),
        }),
      ),
    ]),
    compaction: Schema.NullOr(Schema.Struct({ trigger: Schema.String })).pipe(
      Schema.decodeTo(SessionActivitySchema.fields.compaction, {
        decode: SchemaGetter.transform((compaction) =>
          compaction !== null && isCompactionTrigger(compaction.trigger)
            ? { trigger: compaction.trigger }
            : null,
        ),
        encode: SchemaGetter.transform((compaction) => compaction),
      }),
    ),
  }),
);
const LaterTerminalSchema = SessionTerminalSchema.mapFields(
  Struct.assign({ outcome: valueOr(terminalOutcomes, "interrupted") }),
);
// An extension this client cannot place is not active: nothing is read from it.
const unknownExtensionReason = "This version does not know the state it is in";
const extensionStates = ["running", "stopped"] as const;
const LaterExtensionSlotsSchema = Schema.Record(
  Schema.String,
  Schema.Union([
    ExtensionSlotSchema,
    Schema.Struct({
      status: Schema.String.check(
        Schema.makeFilter(
          (status) => !extensionStates.some((known) => known === status),
        ),
      ),
      revision: ExtensionRevisionSchema,
    }).pipe(
      Schema.decodeTo(ExtensionSlotSchema, {
        decode: SchemaGetter.transform(({ revision }) => ({
          status: "stopped" as const,
          revision,
          reason: unknownExtensionReason,
        })),
        encode: SchemaGetter.transform((slot) => slot),
      }),
    ),
  ]),
);
const LaterExtensionStatusSchema = ExtensionStatusSchema.mapFields(
  Struct.assign({ status: Schema.String }),
).pipe(
  Schema.decodeTo(ExtensionStatusSchema, {
    decode: SchemaGetter.transform((extension) => {
      const status = extensionStates.find(
        (known) => known === extension.status,
      );
      return status === undefined
        ? {
            ...extension,
            status: "stopped" as const,
            reason: unknownExtensionReason,
          }
        : { ...extension, status };
    }),
    encode: SchemaGetter.transform((extension) => extension),
  }),
);
const LaterPendingPromptSchema = SessionPendingPromptSchema.mapFields(
  Struct.assign({
    delivery: valueOr([...promptDeliveries, "unknown"], "unknown"),
  }),
);
const laterHistory = {
  pending: SessionPendingPromptsSchema.mapFields(
    Struct.assign({ prompts: Schema.Array(LaterPendingPromptSchema) }),
  ),
  extensions: LaterExtensionSlotsSchema,
  messages: Schema.Array(
    SessionMessageSchema.mapFields(
      Struct.assign({ value: LaterModelMessageSchema }),
    ),
  ),
  terminals: Schema.Array(LaterTerminalSchema),
  sandboxFailures: Schema.optionalKey(
    knownItems(
      SandboxFailureEventSchema,
      SandboxFailureEventSchema.mapFields(
        Struct.assign({ tag: Schema.String }),
      ),
    ),
  ),
  compactions: Schema.optionalKey(
    Schema.Array(
      SessionCompactionMarkerSchema.mapFields(
        Struct.assign({
          trigger: Schema.NullOr(Schema.String).pipe(
            Schema.decodeTo(Schema.NullOr(SessionCompactionTriggerSchema), {
              decode: SchemaGetter.transform((trigger) =>
                isCompactionTrigger(trigger) ? trigger : null,
              ),
              encode: SchemaGetter.transform((trigger) => trigger),
            }),
          ),
        }),
      ),
    ),
  ),
  compactionNotices: Schema.optionalKey(
    knownItems(
      SessionCompactionNoticeSchema,
      SessionCompactionNoticeSchema.mapFields(
        Struct.assign({ trigger: Schema.String, result: Schema.String }),
      ),
    ),
  ),
  activity: LaterActivitySchema,
};
const laterActivity = Struct.assign({ activity: LaterActivitySchema });
const LaterSnapshotSchema = SessionSnapshotSchema.mapFields(
  Struct.assign(laterHistory),
) satisfies Schema.Codec<SessionSnapshot, unknown>;
const LaterFrameSchema = Schema.Union([
  HeartbeatFrameSchema,
  ActivityFrameSchema.mapFields(laterActivity),
  ToolOutputFrameSchema.mapFields(laterActivity),
  UpdateFrameSchema.mapFields(Struct.assign(laterHistory)),
  ProgressFrameSchema.mapFields(laterActivity),
  ResetFrameSchema.mapFields(Struct.assign({ baseline: LaterSnapshotSchema })),
]) satisfies Schema.Codec<SessionFrame, unknown>;

/** A frame of a later host, of a kind this client does not know. */
export type UnknownSessionFrame = Readonly<{
  kind: "unknown";
  /** It names a history cursor, so it says something about what is saved. */
  durable: boolean;
}>;
const knownFrameKinds: readonly string[] = frameKinds;
const UnknownFrameSchema = Schema.Struct({
  kind: Schema.String.check(
    Schema.makeFilter((kind) => !knownFrameKinds.includes(kind)),
  ),
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** Decode a durable command acceptance value at an RPC boundary. */
export const AcceptedSchema: Schema.Codec<Accepted> = Schema.Struct({
  status: Schema.Literal("accepted"),
  commandId: Schema.String,
  sessionId: Schema.optionalKey(Schema.String),
});
/** Parse the relay's custody acknowledgment without implying Agent acceptance. */
export const HeldSchema: Schema.Codec<Held> = Schema.Struct({
  status: Schema.Literal("held"),
  reason: Schema.Literal("recipient_offline"),
  message: Schema.Literal("waiting: recipient offline"),
});
/** A delegated send is accepted by its owner or held in durable mail custody. */
export const DelegationReceiptSchema: Schema.Codec<DelegationReceipt> =
  Schema.Union([AcceptedSchema, HeldSchema]);
const decodeDelegationReceipt = Schema.decodeUnknownSync(
  Schema.fromJsonString(DelegationReceiptSchema),
  { onExcessProperty: "error" },
);
/** Decode one delegated send's acceptance or durable-custody result. */
export function parseDelegationReceipt(value: string): DelegationReceipt {
  return decodeDelegationReceipt(value);
}
const UnknownRequestSchema = Schema.Struct({
  status: Schema.Literal("unknown"),
});
const WithdrawResultSchema: Schema.Codec<WithdrawResult> = Schema.Union([
  AcceptedSchema,
  UnknownRequestSchema,
]);
const decodeWithdrawResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(WithdrawResultSchema),
);

/** Decode the owner's atomic request resolution. */
export function parseWithdrawResult(value: string): WithdrawResult {
  return decodeWithdrawResult(value);
}
const CancelResultSchema: Schema.Codec<CancelResult> = Schema.Union([
  AcceptedSchema,
  UnknownRequestSchema,
  Schema.Struct({
    status: Schema.Literal("too_late"),
    commandId: Schema.String,
  }),
]);
const ForkedSessionSchema: Schema.Codec<ForkedSession> = Schema.Struct({
  sessionId: Schema.String,
});

const decodeSnapshot = Schema.decodeUnknownSync(
  Schema.fromJsonString(LaterSnapshotSchema),
);
const decodeFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(LaterFrameSchema),
);
const decodeAccepted = Schema.decodeUnknownSync(
  Schema.fromJsonString(AcceptedSchema),
);
const decodeCancelResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(CancelResultSchema),
);
const decodeForkedSession = Schema.decodeUnknownSync(
  Schema.fromJsonString(ForkedSessionSchema),
);
const decodeError = Schema.decodeUnknownSync(
  Schema.fromJsonString(ShiitakeErrorWireSchema),
);
const decodeExtensionStatus = Schema.decodeUnknownSync(
  Schema.fromJsonString(LaterExtensionStatusSchema),
);
const decodeExtensionStatuses = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(LaterExtensionStatusSchema)),
);
const decodeJsonValue = Schema.decodeUnknownSync(
  Schema.fromJsonString(JsonValueSchema),
);

/** Parse one serialized extension status. */
export function parseExtensionStatus(value: string): ExtensionStatusV0 {
  return decodeExtensionStatus(value);
}

/** Parse the serialized list of rostered extension statuses. */
export function parseExtensionStatuses(
  value: string,
): readonly ExtensionStatusV0[] {
  return decodeExtensionStatuses(value);
}

/** Parse one encoded extension command output; its contract decodes it. */
export function parseExtensionOutput(value: string): Json {
  return decodeJsonValue(value);
}

/** Parse one serialized command acceptance using Shiitake's public grammar. */
export function parseAccepted(value: string): Accepted {
  return decodeAccepted(value);
}

/** Parse one serialized cancel outcome: accepted, or too late. */
export function parseCancelResult(value: string): CancelResult {
  return decodeCancelResult(value);
}

/** Decode the host-authorized newest pending lookup, including an empty result. */
export function parseLatestPendingPrompt(
  value: string,
): SessionPendingPrompt | null {
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.NullOr(LaterPendingPromptSchema)),
  )(value);
}

/** Parse one serialized fork result using the public Session grammar. */
export function parseForkedSession(value: string): ForkedSession {
  return decodeForkedSession(value);
}

/** Exact command facts shared by Session clients and host fleet transports. */
export const commandSettlementSchema = Schema.Struct({
  acceptedSender: Schema.NullOr(Schema.String),
  delegator: Schema.NullOr(Schema.String),
  terminal: SessionTerminalSchema,
  content: Schema.String,
  usage: Schema.Array(
    Schema.Struct({ provider: Schema.String, model: Schema.String, usage }),
  ),
  toolCalls: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  waitingOnYou: Schema.Array(
    Schema.Struct({
      itemId: Schema.String,
      kind: Schema.String,
      summary: Schema.String,
    }),
  ).check(Schema.isMaxLength(8)),
}) satisfies Schema.Codec<CommandSettlement>;
const LaterSettlementSchema = commandSettlementSchema.mapFields(
  Struct.assign({ terminal: LaterTerminalSchema }),
);

/** A timeout is null on the JSON wire and undefined at the client boundary. */
export function parseCommandSettlement(
  value: string,
): CommandSettlement | undefined {
  return (
    Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.NullOr(LaterSettlementSchema)),
    )(value) ?? undefined
  );
}

/** Parse one serialized snapshot using the public Session grammar. */
export function parseSessionSnapshot(value: string): SessionSnapshot {
  return decodeSnapshot(value);
}

/** Parse one serialized frame using the public Session grammar. */
export function parseSessionFrame(value: string): SessionFrame {
  return decodeFrame(value);
}

const decodeAnyFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([LaterFrameSchema, UnknownFrameSchema])),
);
const isUnknownFrame = Schema.is(UnknownFrameSchema);

/**
 * Parse one serialized frame, or say that its kind is not known here. A known
 * kind with wrong contents is still refused.
 */
export function readSessionFrame(
  value: string,
): SessionFrame | UnknownSessionFrame {
  const frame = decodeAnyFrame(value);
  return isUnknownFrame(frame)
    ? { kind: "unknown", durable: frame.cursor !== undefined }
    : frame;
}

/** Parse one serialized canonical Shiitake failure. */
export function parseShiitakeError(value: string): ShiitakeError {
  const failure = decodeError(value);
  return new ShiitakeError(
    failure.boundary,
    failure.cause,
    failure.message,
    failure.requestId,
    undefined,
    failure.retryHint,
  );
}

const summaryStates = ["needs_you", "running", "errored", "done"] as const;
const decodeSessionSummaryPage = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      sessions: Schema.Array(
        Schema.Union([
          Schema.Struct({
            sessionId: Schema.NonEmptyString,
            state: Schema.Literal("unavailable"),
          }),
          Schema.Struct({
            sessionId: Schema.NonEmptyString,
            createdAt: Schema.Number,
            lastActivityAt: Schema.Number,
            settledAt: Schema.optionalKey(Schema.Number),
            title: Schema.String,
            state: valueOr([...summaryStates, "unknown"], "unknown"),
          }),
        ]),
      ),
      next: Schema.optional(Schema.NonEmptyString),
    }),
  ),
);

/** Decode the existing bounded saved-conversation projection. */
export function parseSessionSummaryPage(
  value: string,
): LaterSessionSummaryPage {
  const page = decodeSessionSummaryPage(value);
  return { sessions: page.sessions, next: page.next };
}

const decodeCreatedSession = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ sessionId: Schema.NonEmptyString })),
);

const decodeDeletedSession = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ deleted: Schema.Boolean })),
);

/** Decode whether the owner deleted an existing Session. */
export function parseDeletedSession(value: string): boolean {
  return decodeDeletedSession(value).deleted;
}

/** Decode the fresh identity issued by the Agent owner. */
export function parseCreatedSession(value: string): string {
  return decodeCreatedSession(value).sessionId;
}
