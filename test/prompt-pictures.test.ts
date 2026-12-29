import { describe, expect, it } from "vitest";
import * as Result from "effect/Result";
import {
  decodeClientAcceptedCommand,
  decodeClientSessionCommand,
  decodeClientSessionCommandRequest,
} from "../src/client-boundary.js";
import { createSessionHttpRoutes } from "../src/http-routes.js";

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

/** A PNG header that states these pixels; the decoder reads no further. */
function pngHeader(width: number, height: number) {
  const bytes = Uint8Array.from(atob(png), (at) => at.charCodeAt(0));
  const header = new DataView(bytes.buffer);
  header.setUint32(16, width);
  header.setUint32(20, height);
  return btoa(String.fromCharCode(...bytes));
}

describe("picture and message bounds", () => {
  it("leave a line in place of a picture past 8,000 pixels on a side", () => {
    const admitted = Result.getOrThrow(
      decodeClientSessionCommand(
        prompt([
          { data: pngHeader(30_000, 30_000), mimeType: "image/png" },
          { data: pngHeader(8000, 8000), mimeType: "image/png" },
        ]),
      ),
    );
    expect(admitted).toEqual({
      ...prompt([{ data: pngHeader(8000, 8000), mimeType: "image/png" }]),
      text: "look\n(Picture not shown: it is larger than 8,000 pixels on a side.)",
    });
  });

  const refusal = async (images: readonly string[]) => {
    const unreached = () => {
      throw new Error("An over-size message reaches no Session");
    };
    const routes = createSessionHttpRoutes(
      unreached,
      unreached,
      unreached,
      unreached,
      unreached,
      unreached,
    );
    const response = await routes.request("/sessions/s/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: prompt(
          images.map((data) => ({ data, mimeType: "image/png" })),
        ),
      }),
    });
    expect(response.status).toBe(400);
    const answer: unknown = await response.json();
    return answer;
  };

  it("say the size and the limit of an over-size message", async () => {
    const half = "A".repeat(900 * 1024);
    expect(await refusal([half, half])).toMatchObject({
      message:
        "This message with its pictures is 1,801 KB. The most one message can be is 1,660 KB.",
    });
  });

  it("say the size and the limit of an over-size picture", async () => {
    expect(await refusal(["A".repeat(1024 * 1024 + 4)])).toMatchObject({
      message:
        "A picture in this message is 1,025 KB encoded. The most one picture can be is 1,024 KB.",
    });
  });
});
