import * as Schema from "effect/Schema";
const encoder = new TextEncoder();
const boundedId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter((value) => encoder.encode(value).byteLength <= 256),
);
/** Durable extension attribution with bounded identity and correlation. */
export const ExtensionAdmissionOriginSchema = Schema.Struct({
  kind: Schema.Literal("extension"),
  extensionId: boundedId,
  correlation: Schema.NullOr(boundedId),
});
