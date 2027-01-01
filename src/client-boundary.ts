import {
  maximumPromptBytes,
  maximumPromptImageCharacters,
  promptBytes,
} from "./prompt-bytes.js";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { imageSize } from "image-size";

import { ShiitakeError } from "./errors.js";

const encoder = new TextEncoder();

function boundedText(maximumBytes: number) {
  return Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(maximumBytes),
    Schema.makeFilter(
      (value) => encoder.encode(value).byteLength <= maximumBytes,
    ),
  );
}

/** A lone UTF-16 surrogate; SQLite's UTF-8 text columns cannot store one. */
const loneSurrogate = /\p{Cs}/u;
/**
 * Session and request ids are indexed SQLite text, so they must be well-formed
 * Unicode: a lone surrogate would be stored as U+FFFD and never match again.
 */
const boundedId = boundedText(256).check(
  Schema.makeFilter((value) => !loneSurrogate.test(value)),
);
/**
 * The one prompt-text grammar. Human, mail, host and extension prompts are all
 * admitted through the accepted-command door under this bound. Text is
 * stored exactly as sent: no decoder trims it.
 */
const PromptTextSchema = boundedText(256 * 1024);
/** Bounded image payload admitted and persisted by the Session owner. */
export const PromptImageSchema = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(maximumPromptImageCharacters),
    Schema.isBase64(),
  ),
  mimeType: Schema.String.check(
    Schema.makeFilter((value) =>
      ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(value),
    ),
  ),
});
const PromptImagesSchema = Schema.Array(PromptImageSchema).check(
  Schema.isMinLength(1),
);
/** Delivery policy for input accepted while a Session run is active. */
export type PromptDelivery = "steer" | "followUp";
const PromptDeliverySchema = Schema.Literals(["steer", "followUp"]);
const SessionIdSchema = boundedId;
/** One bounded exact-command read, shared by the in-process and HTTP doors. */
export const decodeClientSettlementRequest = Schema.decodeUnknownResult(
  Schema.Struct({
    commandId: boundedId,
    timeoutMs: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(30_000),
    ),
  }),
  { onExcessProperty: "error" },
);
/** Query encoding of the same bounded exact-command read. */
export const decodeClientSettlementQuery = Schema.decodeUnknownResult(
  Schema.Struct({
    commandId: boundedId,
    timeoutMs: Schema.NumberFromString.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 0, maximum: 30_000 }),
    ),
  }),
  { onExcessProperty: "error" },
);
const decodeSessionPageCursorValue = Schema.decodeUnknownResult(
  boundedText(512),
);
/** A retry-stable Session creation request. */
export const SessionCreationRequestSchema = Schema.Struct({
  requestId: boundedId,
});
/** Text and images admitted as one prompt command. */
export const PromptCommandSchema = Schema.Struct({
  delivery: PromptDeliverySchema,
  requestId: boundedId,
  type: Schema.Literal("prompt"),
  text: Schema.String.check(
    Schema.isMaxLength(256 * 1024),
    Schema.makeFilter(
      (value) => encoder.encode(value).byteLength <= 256 * 1024,
    ),
  ),
  images: Schema.optionalKey(PromptImagesSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.text.length > 0 || (value.images?.length ?? 0) > 0) &&
      promptBytes(value.text, value.images) <= maximumPromptBytes,
  ),
);
/** The command to stop the active run and its queued prompts. */
export const AbortCommandSchema = Schema.Struct({
  type: Schema.Literal("abort"),
});
/** An exact accepted-command cancellation request. */
export const CancelCommandSchema = Schema.Struct({
  commandId: boundedId,
  onlyIfPending: Schema.optional(Schema.Boolean),
  type: Schema.Literal("cancel"),
});
/**
 * Have the Agent read one waiting message right away. The person's own older
 * waiting messages go with it, so their order stays; a running call is not
 * stopped but goes on in the background.
 */
const SendNowCommandSchema = Schema.Struct({
  commandId: boundedId,
  type: Schema.Literal("send_now"),
});
/**
 * One human-to-human line recorded into an idle Session outside any run, for
 * example during a live takeover: `operator` is a person answering for the
 * Agent, `party` is the other side's message while the Agent is held. It is
 * context for later runs, is idempotent by request id and starts no run.
 */
const OperatorCommandSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("operator"),
    requestId: boundedId,
    author: Schema.Literal("operator"),
    text: PromptTextSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("operator"),
    requestId: boundedId,
    author: Schema.Literal("party"),
    text: PromptCommandSchema.fields.text,
    images: PromptCommandSchema.fields.images,
  }).check(
    Schema.makeFilter(
      (value) =>
        (value.text.length > 0 || (value.images?.length ?? 0) > 0) &&
        promptBytes(value.text, value.images) <= maximumPromptBytes,
    ),
  ),
]);
const BranchCommandSchema = Schema.Struct({
  type: Schema.Literal("branch"),
  entryId: boundedId,
});
const ForkCommandSchema = Schema.Struct({
  type: Schema.Literal("fork"),
  entryId: boundedId,
});
/**
 * Compact the Session's context now. It is accepted Session work, queued
 * behind any running work and idempotent by `requestId`; it runs no model
 * turn beyond the summary and never enters model context or a title.
 */
/** Bounded focus text a manual compaction passes to its summary. */
export const CompactionInstructionsSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4_096),
);
const CompactCommandSchema = Schema.Struct({
  type: Schema.Literal("compact"),
  requestId: boundedId,
  /** Focus for the summary, appended as Pi's "Additional focus". */
  instructions: Schema.optionalKey(CompactionInstructionsSchema),
});
/** Work the accepted-command door admits: a prompt or a compaction request. */
/** Queued prompt or compaction work accepted by an engine. */
export const AcceptedCommandSchema = Schema.Union([
  PromptCommandSchema,
  CompactCommandSchema,
]);
/**
 * The longest Session title, in Unicode code points; the derived first-prompt
 * title uses the same bound.
 */
export const sessionTitleLimit = 120;
/** One user-set Session title: trimmed, single-line and bounded. */
export const SessionTitleSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      value.trim() === value &&
      !/\p{Cc}/u.test(value) &&
      Array.from(value).length <= sessionTitleLimit,
  ),
);
/**
 * Set or clear the user's Session title. It is display metadata only: it
 * overrides the first-prompt title everywhere the title shows, and `null`
 * restores the derived title. Session identity and history are unchanged.
 */
const TitleCommandSchema = Schema.Struct({
  type: Schema.Literal("title"),
  title: Schema.NullOr(SessionTitleSchema),
});
/** The complete closed Session command vocabulary. */
export const SessionCommandSchema = Schema.Union([
  PromptCommandSchema,
  AbortCommandSchema,
  CancelCommandSchema,
  SendNowCommandSchema,
  BranchCommandSchema,
  ForkCommandSchema,
  OperatorCommandSchema,
  CompactCommandSchema,
  TitleCommandSchema,
]);
const SessionCommandRequestSchema = Schema.Struct({
  command: SessionCommandSchema,
});
/** Bounded history-read options accepted by a Session. */
export const ReadOptionsSchema = Schema.Struct({
  includeSandboxFailures: Schema.optional(Schema.Boolean),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
  ),
  before: Schema.optional(boundedText(512)),
});
const ReadQuerySchema = Schema.Struct({
  includeSandboxFailures: Schema.optional(Schema.Literal("true")),
  limit: Schema.optional(
    Schema.NumberFromString.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: 200 }),
    ),
  ),
  before: Schema.optional(boundedText(512)),
});
const SubscribeOptionsSchema = Schema.Struct({
  includeSandboxFailures: Schema.optional(Schema.Boolean),
  after: Schema.optional(Schema.String),
});
const EventsQuerySchema = Schema.Struct({
  includeSandboxFailures: Schema.optional(Schema.Literal("true")),
  mode: Schema.optional(Schema.Literal("subscribe")),
  after: Schema.optional(Schema.String),
  limit: Schema.optional(
    Schema.NumberFromString.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: 200 }),
    ),
  ),
});
const closed = { onExcessProperty: "error" } as const;
const decodeSessionIdValue = Schema.decodeUnknownResult(
  SessionIdSchema,
  closed,
);
/** Decode the request body that reserves a Session identity. */
export const decodeClientSessionCreationRequest = Schema.decodeUnknownResult(
  SessionCreationRequestSchema,
  closed,
);
const decodeStatedAccepted = Schema.decodeUnknownResult(
  AcceptedCommandSchema,
  closed,
);
/**
 * The accepted-command door's one decoder for queued Session work. An
 * in-process client, such as a hosted editor, is admitted only here.
 */
export function decodeClientAcceptedCommand(
  ...stated: Parameters<typeof decodeStatedAccepted>
) {
  return Result.map(decodeStatedAccepted(...stated), withReadablePictures);
}
/** Decode one owner-issued identity (command, extension or cursor). */
export const decodeClientIdentity = Schema.decodeUnknownResult(boundedId);
const pictureTypes: ReadonlyMap<string, string> = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
]);
/** The widest or tallest picture a model provider takes. */
const maximumPictureSide = 8000;
/** What the bytes themselves are; nothing when no picture can be read there. */
const readPicture = Option.liftThrowable((data: string) => {
  // Filled in place: `Uint8Array.from` would first list every byte.
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at += 1) bytes[at] = raw.charCodeAt(at);
  const { type, width, height } = imageSize(bytes);
  const found = pictureTypes.get(type ?? "");
  if (found === undefined || !(width > 0 && height > 0))
    throw new Error("Not a supported picture");
  return {
    mimeType: found,
    fits: width <= maximumPictureSide && height <= maximumPictureSide,
  };
});
/** Stands where an unreadable picture was, in the words the chat shows. */
const unreadPictureLine =
  "(Picture not shown: the data is not a PNG, JPEG, GIF or WebP image.)";
const widePictureLine = `(Picture not shown: it is larger than ${maximumPictureSide.toLocaleString("en-US")} pixels on a side.)`;

/**
 * A provider refuses a request holding a mislabelled or unreadable picture,
 * and a saved chat would send it again every time. So a picture is admitted
 * under the type its bytes are, and one that cannot be read leaves only a line.
 */
function withReadablePictures<Command extends SessionCommand>(
  command: Command,
) {
  return command.type === "prompt" ? readablePrompt(command) : command;
}
type PromptSessionCommand = Extract<SessionCommand, { type: "prompt" }>;
function readablePrompt(command: PromptSessionCommand): PromptSessionCommand {
  if (command.images === undefined) return command;
  const lines = new Set<string>();
  const images = command.images.flatMap((image) =>
    Option.match(readPicture(image.data), {
      onNone: () => {
        lines.add(unreadPictureLine);
        return [];
      },
      onSome: ({ mimeType, fits }) => {
        if (fits) return [{ ...image, mimeType }];
        lines.add(widePictureLine);
        return [];
      },
    }),
  );
  const { images: sent, ...rest } = command;
  const readable = images.length === 0 ? rest : { ...rest, images };
  if (images.length === sent.length) return readable;
  const text = [command.text, ...lines].filter(Boolean).join("\n");
  // A message already at the text bound keeps its own words.
  return encoder.encode(text).byteLength > 256 * 1024
    ? readable
    : { ...readable, text };
}

const decodeStatedCommand = Schema.decodeUnknownResult(
  SessionCommandSchema,
  closed,
);
/** Decode one closed command before engine admission. */
export function decodeClientSessionCommand(
  ...stated: Parameters<typeof decodeStatedCommand>
) {
  return Result.map(decodeStatedCommand(...stated), withReadablePictures);
}
const decodeStatedCommandRequest = Schema.decodeUnknownResult(
  SessionCommandRequestSchema,
  closed,
);
/** Decode the HTTP command envelope. */
export function decodeClientSessionCommandRequest(
  ...stated: Parameters<typeof decodeStatedCommandRequest>
) {
  return Result.map(decodeStatedCommandRequest(...stated), ({ command }) => ({
    command: withReadablePictures(command),
  }));
}
const decodeReadOptionsValue = Schema.decodeUnknownResult(
  Schema.Union([ReadOptionsSchema, Schema.Undefined]),
  closed,
);
/** Decode bounded history options from an HTTP query. */
export const decodeClientReadQuery = Schema.decodeUnknownResult(
  ReadQuerySchema,
  closed,
);
const decodeSubscribeOptionsValue = Schema.decodeUnknownResult(
  SubscribeOptionsSchema,
  closed,
);
/** Decode the strict-after replay cursor from an HTTP query. */
export const decodeClientEventsQuery = Schema.decodeUnknownResult(
  EventsQuerySchema,
  closed,
);

/** Normalized C1 read policy after the public option bag is decoded once. */
export type ClientReadOptions = Readonly<{
  includeSandboxFailures?: boolean;
  limit: number;
  before?: string;
}>;

/** Public Session command inferred from its one runtime parser. */
export type SessionCommand = Schema.Schema.Type<typeof SessionCommandSchema>;

/** Public prompt command accepted as durable Session work. */
export type PromptCommand = Schema.Schema.Type<typeof PromptCommandSchema>;

/** Cancel the running turn and all queued prompts, retaining their text. */
export type AbortCommand = Schema.Schema.Type<typeof AbortCommandSchema>;

/** Public command that cancels exactly one accepted request. */
export type CancelCommand = Schema.Schema.Type<typeof CancelCommandSchema>;

/** Public command that has the Agent read one waiting message right away. */
export type SendNowCommand = Extract<
  SessionCommand,
  Readonly<{ type: "send_now" }>
>;

/** Public command that selects one complete entry as the active lineage leaf. */
export type BranchCommand = Extract<
  SessionCommand,
  Readonly<{ type: "branch" }>
>;

/**
 * Record one operator or party line without starting a run.
 * A held party line may carry text, pictures, or both. Its pictures are user
 * context for the next run; an operator answer stays text-only.
 */
export type OperatorCommand = Extract<
  SessionCommand,
  Readonly<{ type: "operator" }>
>;

/** Public command that compacts the Session's context as queued work. */
export type CompactCommand = Extract<
  SessionCommand,
  Readonly<{ type: "compact" }>
>;

/** Accepted Session work the door admits and Watchdog queues. */
export type AcceptedWork = Schema.Schema.Type<typeof AcceptedCommandSchema>;

/** Public command that sets or clears the user's Session title. */
export type TitleCommand = Extract<SessionCommand, Readonly<{ type: "title" }>>;

/** Public command that creates a new Session from one complete entry lineage. */
export type ForkCommand = Extract<SessionCommand, Readonly<{ type: "fork" }>>;

/** Exact C2 replay position after the public option bag is decoded once. */
export type ClientSubscribeOptions = Readonly<{
  after?: string;
  includeSandboxFailures?: boolean;
}>;

/** Decode one ordinary Session-id value without exposing input detail. */
export function decodeClientSessionId(value: string): string {
  const decoded = decodeSessionIdValue(value);
  if (decoded._tag === "Failure")
    throw new ShiitakeError("contract", "invalid", "Session id is invalid");
  return decoded.success;
}

/** Decode one opaque session-page cursor; its owner decodes the position. */
export function decodeClientPageCursor(value: string): string {
  const decoded = decodeSessionPageCursorValue(value);
  if (decoded._tag === "Failure")
    throw new ShiitakeError("contract", "invalid", "Session cursor is invalid");
  return decoded.success;
}

/** Decode the exact public Session creation request. */
export function decodeClientSessionCreationRequestId(
  value: Schema.Schema.Type<typeof SessionCreationRequestSchema>,
): string {
  const decoded = decodeClientSessionCreationRequest(value);
  if (decoded._tag === "Failure")
    throw new ShiitakeError(
      "contract",
      "invalid",
      "Session creation request is invalid",
    );
  return decoded.success.requestId;
}

/** Decode and normalize the exact public C1 read option bag. */
export function decodeClientReadOptions(
  value: Schema.Schema.Type<typeof ReadOptionsSchema> | undefined,
): ClientReadOptions {
  const decoded = decodeReadOptionsValue(value);
  if (decoded._tag === "Failure")
    throw new ShiitakeError("contract", "invalid", "Read options are invalid");
  const read = decoded.success ?? {};
  let options: ClientReadOptions = { limit: read.limit ?? 200 };
  if (read.before !== undefined) options = { ...options, before: read.before };
  if (read.includeSandboxFailures !== undefined)
    options = {
      ...options,
      includeSandboxFailures: read.includeSandboxFailures,
    };
  return Object.freeze(options);
}

/** Decode the exact public C2 subscribe option bag before cursor classification. */
export function decodeClientSubscribeOptions(
  value: ClientSubscribeOptions,
): ClientSubscribeOptions {
  const decoded = decodeSubscribeOptionsValue(value);
  if (decoded._tag === "Failure")
    throw new ShiitakeError(
      "contract",
      "invalid",
      "Subscribe options are invalid",
    );
  let options: ClientSubscribeOptions = {};
  if (decoded.success.after !== undefined)
    options = { ...options, after: decoded.success.after };
  if (decoded.success.includeSandboxFailures !== undefined)
    options = {
      ...options,
      includeSandboxFailures: decoded.success.includeSandboxFailures,
    };
  return Object.freeze(options);
}

/** Take one decoder result, or reject with a sanitized contract error. */
export function requireDecoded<A, E>(
  decoded: Result.Result<A, E>,
  message: string,
): A {
  if (Result.isFailure(decoded))
    throw new ShiitakeError("contract", "invalid", message);
  return decoded.success;
}
