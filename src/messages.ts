import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as Struct from "effect/Struct";
import { valueOr } from "./later-release.js";
import {
  ModelFailureSchema,
  type ModelFailure,
} from "@fungi.computer/mule/model-failure";
import type {
  ImageContent,
  JsonValue,
  SystemMessage,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type { ModelMessage } from "./client.js";
/** Pi JSON values retained in provider and tool metadata. */
export const jsonValue: Schema.Codec<JsonValue> = Schema.suspend(() =>
  Schema.Union([
    Schema.String,
    Schema.Number,
    Schema.Boolean,
    Schema.Null,
    Schema.Array(jsonValue),
    Schema.Record(Schema.String, jsonValue),
  ]),
);
/** Provider-native text with its optional replay signature. */
export const textContent: Schema.Codec<TextContent> = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
  textSignature: Schema.optionalKey(Schema.String),
});
const thinkingContent: Schema.Codec<ThinkingContent> = Schema.Struct({
  type: Schema.Literal("thinking"),
  thinking: Schema.String,
  thinkingSignature: Schema.optionalKey(Schema.String),
  redacted: Schema.optionalKey(Schema.Boolean),
});
/** Provider-native encoded image and media type. */
export const imageContent: Schema.Codec<ImageContent> = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.String,
  mimeType: Schema.String,
});
/** A provider tool-call intention with its replay metadata. */
export const StoredToolCallSchema: Schema.Codec<ToolCall> = Schema.Struct({
  type: Schema.Literal("toolCall"),
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.Record(Schema.String, jsonValue),
  thoughtSignature: Schema.optionalKey(Schema.String),
  namespace: Schema.optionalKey(Schema.String),
  argumentsError: Schema.optionalKey(Schema.String),
});
/** Provider-native usage grammar shared by stored messages and settlement facts. */
export const usage: Schema.Codec<Usage> = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  cacheWrite1h: Schema.optionalKey(Schema.Number),
  reasoning: Schema.optionalKey(Schema.Number),
  totalTokens: Schema.Number,
  cost: Schema.Struct({
    input: Schema.Number,
    output: Schema.Number,
    cacheRead: Schema.Number,
    cacheWrite: Schema.Number,
    total: Schema.Number,
    totalFromProvider: Schema.optionalKey(Schema.Boolean),
  }),
});
/** Provider-native user text or multimodal content. */
export const userMessage: Schema.Codec<UserMessage> = Schema.Struct({
  role: Schema.Literal("user"),
  content: Schema.Union([
    Schema.String,
    Schema.mutable(Schema.Array(Schema.Union([textContent, imageContent]))),
  ]),
  timestamp: Schema.Number,
});
/** Plain user text retained as an admitted prompt. */
export const promptMessage = Schema.Struct({
  role: Schema.Literal("user"),
  content: Schema.String,
  timestamp: Schema.Number,
});
type StoredPiTool = NonNullable<SystemMessage["toolsAdded"]>[number];
const storedToolParameters: Schema.Codec<StoredPiTool["parameters"]> =
  Schema.Record(Schema.String, jsonValue);
const storedToolSampling: Schema.Codec<
  NonNullable<StoredPiTool["constrainedSampling"]>
> = Schema.Union([
  Schema.Literal(false),
  Schema.Struct({
    type: Schema.Literal("json_schema"),
    strict: Schema.Literals(["prefer", "require"]),
  }),
  Schema.Struct({
    type: Schema.Literal("grammar"),
    variants: Schema.Struct({
      openai_lark: Schema.optionalKey(Schema.String),
      openai_regex: Schema.optionalKey(Schema.String),
    }),
  }),
]);
const storedPiTool: Schema.Codec<StoredPiTool> = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  parameters: storedToolParameters,
  constrainedSampling: Schema.optionalKey(storedToolSampling),
});
const systemMessage: Schema.Codec<SystemMessage> = Schema.Struct({
  role: Schema.Literal("system"),
  content: Schema.Union([
    Schema.String,
    Schema.mutable(Schema.Array(textContent)),
  ]),
  sections: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Null])),
  ),
  toolsAdded: Schema.optionalKey(Schema.mutable(Schema.Array(storedPiTool))),
  toolsRemoved: Schema.optionalKey(
    Schema.mutable(Schema.Array(Schema.Struct({ name: Schema.String }))),
  ),
  timestamp: Schema.Number,
});
const stopReasons = [
  "pending",
  "stop",
  "length",
  "toolUse",
  "error",
  "aborted",
  "deferred",
] as const;
const assistantMessage = Schema.Struct({
  role: Schema.Literal("assistant"),
  content: Schema.mutable(
    Schema.Array(
      Schema.Union([textContent, thinkingContent, StoredToolCallSchema]),
    ),
  ),
  api: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  responseModel: Schema.optionalKey(Schema.String),
  responseId: Schema.optionalKey(Schema.String),
  diagnostics: Schema.optionalKey(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({
          type: Schema.String,
          timestamp: Schema.Number,
          error: Schema.optionalKey(
            Schema.Struct({
              name: Schema.optionalKey(Schema.String),
              message: Schema.String,
              stack: Schema.optionalKey(Schema.String),
              code: Schema.optionalKey(
                Schema.Union([Schema.String, Schema.Number]),
              ),
            }),
          ),
          details: Schema.optionalKey(Schema.Record(Schema.String, jsonValue)),
        }),
      ),
    ),
  ),
  usage,
  stopReason: Schema.Literals(stopReasons),
  deferred: Schema.optionalKey(
    Schema.Struct({
      provider: Schema.String,
      modelId: Schema.String,
      api: Schema.String,
      id: Schema.String,
      expiresAt: Schema.optionalKey(Schema.Number),
      pollAfterMs: Schema.optionalKey(Schema.Number),
      data: Schema.optionalKey(jsonValue),
    }),
  ),
  errorMessage: Schema.optionalKey(Schema.String),
  providerError: Schema.optionalKey(Schema.String),
  modelFailure: Schema.optionalKey(ModelFailureSchema),
  rawStopReason: Schema.optionalKey(Schema.String),
  providerThinkingLevel: Schema.optionalKey(Schema.String),
  endTurn: Schema.optionalKey(Schema.Boolean),
  timestamp: Schema.Number,
  durationMs: Schema.optionalKey(Schema.Number),
}) satisfies Schema.Codec<Extract<ModelMessage, { role: "assistant" }>>;
const toolResultMessage: Schema.Codec<Omit<ToolResultMessage, "details">> =
  Schema.Struct({
    role: Schema.Literal("toolResult"),
    toolCallId: Schema.String,
    toolName: Schema.String,
    content: Schema.mutable(
      Schema.Array(Schema.Union([textContent, imageContent])),
    ),
    usage: Schema.optionalKey(usage),
    isError: Schema.Boolean,
    timestamp: Schema.Number,
    durationMs: Schema.optionalKey(Schema.Number),
  });

/** Model content only; application data is carried by the surrounding entry. */
export const StoredPiMessageSchema: Schema.Codec<ModelMessage> = Schema.Union([
  systemMessage,
  userMessage,
  assistantMessage,
  toolResultMessage,
]);

const failureCodes = {
  "usage-limit-reached": true,
  "rate-limit": true,
  model_retired: true,
  overloaded: true,
  provider_unavailable: true,
  provider_rejected: true,
  setup_required: true,
  tools_unsupported: true,
  request_failed: true,
  supplier_timeout: true,
  insufficient_credit: true,
} satisfies Record<ModelFailure["cause"]["code"], true>;
const isModelFailure = Schema.is(ModelFailureSchema);
/**
 * A failure of a later host. A code this client does not know is a request that
 * failed for an unknown reason; the message keeps its own text. A usage limit
 * loses only the part this client does not know. Refusing either would close
 * the whole chat. A known code with wrong contents is still refused.
 */
const LaterModelFailureSchema: Schema.Codec<ModelFailure, unknown> =
  Schema.Union([
    ModelFailureSchema,
    Schema.Struct({
      provider: Schema.String,
      cause: Schema.Struct({
        code: Schema.Literal("usage-limit-reached"),
        cause: Schema.optionalKey(Schema.String),
        resetAt: Schema.optionalKey(Schema.Number),
        limit: Schema.optionalKey(Schema.String),
      }),
    }).pipe(
      Schema.decodeTo(Schema.toType(ModelFailureSchema), {
        decode: SchemaGetter.transform(({ provider, cause }) => {
          const { code, resetAt, ...named } = cause;
          const known = Object.entries(named).filter(([name, value]) =>
            isModelFailure({ provider, cause: { code, [name]: value } }),
          );
          return {
            provider,
            cause: {
              code,
              ...(resetAt !== undefined && { resetAt }),
              ...Object.fromEntries(known),
            },
          };
        }),
        encode: SchemaGetter.forbidden(() => "Only a client reads this"),
      }),
    ),
    Schema.Struct({
      provider: Schema.String,
      cause: Schema.Struct({
        code: Schema.String.check(
          Schema.makeFilter((code) => !Object.hasOwn(failureCodes, code)),
        ),
      }),
    }).pipe(
      Schema.decodeTo(Schema.toType(ModelFailureSchema), {
        decode: SchemaGetter.transform(({ provider }) => ({
          provider,
          cause: { code: "request_failed" as const },
        })),
        encode: SchemaGetter.forbidden(() => "Only a client reads this"),
      }),
    ),
  ]);

/**
 * The same messages as a client reads them from a host of a later release. An
 * answer that stopped for a reason this client does not know is shown as one
 * that did not finish, never as complete.
 */
export const LaterModelMessageSchema: Schema.Codec<ModelMessage, unknown> =
  Schema.Union([
    systemMessage,
    userMessage,
    assistantMessage.mapFields(
      Struct.assign({
        stopReason: valueOr(stopReasons, "error"),
        modelFailure: Schema.optionalKey(LaterModelFailureSchema),
      }),
    ),
    toolResultMessage,
  ]);
