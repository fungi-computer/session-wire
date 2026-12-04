import type { SessionFrame } from "./client.js";
const encodedFrames = new WeakMap<
  SessionFrame,
  Readonly<{ data: string; bytes: number }>
>();
const frameEncoder = new TextEncoder();

/** The feed shares one frame's JSON and byte accounting across its watchers. */
export function encodeSessionFrame(
  frame: SessionFrame,
): Readonly<{ data: string; bytes: number }> {
  const cached = encodedFrames.get(frame);
  if (cached !== undefined) return cached;
  const data = JSON.stringify(frame);
  const encoded = Object.freeze({
    data,
    bytes: frameEncoder.encode(data).byteLength,
  });
  encodedFrames.set(frame, encoded);
  return encoded;
}
