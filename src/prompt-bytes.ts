import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const encoder = new TextEncoder();

/** Base64 characters of one image. Installed clients read queued images under it. */
export const maximumPromptImageCharacters = 1024 * 1024;

/**
 * One message, text and images together, as the JSON its chat entry stores. A
 * Durable Object row holds 2 MB; the rest is room for the entry's other fields.
 */
export const maximumPromptBytes = 1_700_000;

/** Bytes a message takes in its chat entry, escapes and image fields included. */
export function promptBytes(
  text: string,
  images: readonly Readonly<{ mimeType: string; data: string }>[] = [],
): number {
  return encoder.encode(JSON.stringify({ text, images })).byteLength;
}

/** Room for one image's own fields beside its data. */
const imageFieldBytes = 64;

/**
 * Base64 characters for each of `count` images, for every sender that shrinks
 * them: the images of one message share what the text leaves. Under 4 there is
 * no room for any image.
 */
export function promptImageCharacters(text: string, count: number): number {
  const room =
    Math.floor((maximumPromptBytes - promptBytes(text)) / Math.max(1, count)) -
    imageFieldBytes;
  return Math.min(room, maximumPromptImageCharacters);
}

/** The sizes of a prompt request, read even when its bounds refuse it. */
export const decodeSizedPrompt = Schema.decodeUnknownOption(
  Schema.Struct({
    command: Schema.Struct({
      type: Schema.Literal("prompt"),
      text: Schema.String,
      images: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            type: Schema.String,
            mimeType: Schema.String,
            data: Schema.String,
          }),
        ),
      ),
    }),
  }),
);

const kilobytes = (bytes: number) => `${bytes.toLocaleString("en-US")} KB`;

/** The size and limit of a prompt request refused for being too large. */
export function promptSizeMessage(
  request: ReturnType<typeof decodeSizedPrompt>,
): string | undefined {
  return Option.getOrUndefined(
    Option.flatMap(request, ({ command }) => {
      const picture = Math.max(
        0,
        ...(command.images ?? []).map((image) => image.data.length),
      );
      if (picture > maximumPromptImageCharacters)
        return Option.some(
          `A picture in this message is ${kilobytes(Math.ceil(picture / 1024))} encoded. The most one picture can be is ${kilobytes(maximumPromptImageCharacters / 1024)}.`,
        );
      const bytes = promptBytes(command.text, command.images);
      return bytes > maximumPromptBytes
        ? Option.some(
            `This message with its pictures is ${kilobytes(Math.ceil(bytes / 1024))}. The most one message can be is ${kilobytes(Math.floor(maximumPromptBytes / 1024))}.`,
          )
        : Option.none();
    }),
  );
}
