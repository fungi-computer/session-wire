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
