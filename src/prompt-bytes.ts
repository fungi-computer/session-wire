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
