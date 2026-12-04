import * as Schema from "effect/Schema";
/** Operations supported by the deployed Session engine. */
export const SessionCapabilitiesSchema = Schema.Struct({
  deleteSession: Schema.Boolean,
  branch: Schema.Boolean,
  fork: Schema.Boolean,
  title: Schema.Boolean,
  modelPreference: Schema.Boolean,
  extensions: Schema.Boolean,
});
/** Closed capability record advertised by an Agent. */
export type SessionCapabilities = typeof SessionCapabilitiesSchema.Type;
/** Decode the engine's serialized capability response. */
export const parseSessionCapabilities = Schema.decodeUnknownSync(
  Schema.fromJsonString(SessionCapabilitiesSchema),
  { onExcessProperty: "error" },
);
