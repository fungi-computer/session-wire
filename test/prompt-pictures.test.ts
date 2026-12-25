import { describe, expect, it } from "vitest";
import * as Result from "effect/Result";
import {
  decodeClientAcceptedCommand,
  decodeClientSessionCommand,
  decodeClientSessionCommandRequest,
} from "../src/client-boundary.js";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const gif = "R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
const line =
  "(Picture not shown: the data is not a PNG, JPEG, GIF or WebP image.)";

const prompt = (images: readonly { data: string; mimeType: string }[]) => ({
  type: "prompt",
  delivery: "followUp",
  requestId: "r",
  text: "look",
  images: images.map((image) => ({ type: "image", ...image })),
});

describe("pictures admitted with a prompt", () => {
  it("are stored as the type their bytes are, not the label", () => {
    const command = prompt([
      { data: png, mimeType: "image/jpeg" },
      { data: gif, mimeType: "image/webp" },
    ]);
    const admitted = Result.getOrThrow(decodeClientSessionCommand(command));
    expect(admitted).toEqual(
      prompt([
        { data: png, mimeType: "image/png" },
        { data: gif, mimeType: "image/gif" },
      ]),
    );
    expect(
      Result.getOrThrow(decodeClientSessionCommandRequest({ command })).command,
    ).toEqual(admitted);
  });

  it("leave a line, and keep the message, when unreadable", () => {
    const admitted = Result.getOrThrow(
      decodeClientSessionCommand(
        prompt([
          { data: "aGVsbG8=", mimeType: "image/png" },
          // Starts like a PNG and ends there.
          { data: "iVBORw0KGgo=", mimeType: "image/png" },
          { data: png, mimeType: "image/png" },
        ]),
      ),
    );
    expect(admitted).toEqual({
      ...prompt([{ data: png, mimeType: "image/png" }]),
      text: `look\n${line}`,
    });
    // Admitting what was admitted changes nothing.
    expect(Result.getOrThrow(decodeClientSessionCommand(admitted))).toEqual(
      admitted,
    );
  });

  it("are read the same at the door an in-process client uses", () => {
    const admitted = Result.getOrThrow(
      decodeClientAcceptedCommand(
        prompt([
          { data: png, mimeType: "image/jpeg" },
          { data: "aGVsbG8=", mimeType: "image/png" },
        ]),
      ),
    );
    expect(admitted).toEqual({
      ...prompt([{ data: png, mimeType: "image/png" }]),
      text: `look\n${line}`,
    });
  });

  it("leave no image list when none can be read", () => {
    const admitted = Result.getOrThrow(
      decodeClientSessionCommand({
        ...prompt([{ data: "aGk=", mimeType: "image/png" }]),
        text: "",
      }),
    );
    expect(admitted).toEqual({
      type: "prompt",
      delivery: "followUp",
      requestId: "r",
      text: line,
    });
  });
});
