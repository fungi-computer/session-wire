import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

// A reader may be older than the host it reads. A fixed list then holds a value
// the reader does not know. These say what such a value is read as. They are for
// readers only: what is sent or stored keeps the closed list.

/** A value of the list, or `fallback` for any other text. Never another type. */
export function valueOr<const Known extends readonly string[]>(
  known: Known,
  fallback: Known[number],
): Schema.Codec<Known[number], string> {
  return Schema.String.pipe(
    Schema.decodeTo(Schema.Literals(known), {
      decode: SchemaGetter.transform(
        (value) => known.find((item) => item === value) ?? fallback,
      ),
      encode: SchemaGetter.transform((value: string) => value),
    }),
  );
}

/**
 * The items this reader knows. `later` is the same item with any text where
 * `known` has a fixed list: an item that fits only `later` is left out, and one
 * that fits neither is still refused.
 */
export function knownItems<Item, Later>(
  known: Schema.Codec<Item, unknown>,
  later: Schema.Codec<Later, unknown>,
): Schema.Codec<readonly Item[], unknown> {
  const isKnown = Schema.is(known);
  return Schema.Array(Schema.Union([known, later])).pipe(
    Schema.decodeTo(Schema.Array(Schema.toType(known)), {
      decode: SchemaGetter.transform((items) =>
        items.filter((item): item is Item & typeof item => isKnown(item)),
      ),
      encode: SchemaGetter.transform((items) => items),
    }),
  );
}
