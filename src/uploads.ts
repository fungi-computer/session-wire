import * as Schema from "effect/Schema";

/** Request header naming the uploaded file, percent-encoded. */
export const sessionUploadNameHeader = "x-fungi-upload-name";

/** The most one chat file may hold. */
export const maximumSessionUploadBytes = 32 * 1024 * 1024;

/** Why a chat file was not saved. A host answers one of these, never a path. */
export const SessionUploadFailureSchema = Schema.Literals([
  "too_large",
  "invalid_name",
  "storage_full",
  "no_computer",
  "starting",
  "unfunded",
  "outside_chat",
  "archived",
  "not_allowed",
  "conflict",
  "busy",
  "rate_limited",
  "connection",
  "unavailable",
]);
/** One cause from the closed set of chat upload failures. */
export type SessionUploadFailure = typeof SessionUploadFailureSchema.Type;

const failureSchema = Schema.fromJsonString(
  Schema.Struct({
    error: SessionUploadFailureSchema,
    /** The Computer's own plain words, when it gave any. */
    reason: Schema.optionalKey(Schema.String),
  }),
);
const savedSchema = Schema.fromJsonString(
  Schema.Struct({
    computerId: Schema.String,
    path: Schema.String,
    name: Schema.String,
    size: Schema.Number,
  }),
);
/** Where one chat file was saved. */
export type SavedSessionUpload = typeof savedSchema.Type;

const decodeFailure = Schema.decodeUnknownOption(failureSchema);
const decodeSaved = Schema.decodeUnknownSync(savedSchema);

/** A chat file that was not saved, and why. */
export class SessionUploadError extends Error {
  /** Carry the closed-set cause and, when the host said one, its own words. */
  constructor(
    readonly code: SessionUploadFailure,
    readonly reason?: string,
    options?: ErrorOptions,
  ) {
    super(reason ?? `The file was not saved (${code})`, options);
    this.name = "SessionUploadError";
  }
}

/** Save one file on the Agent's Home Computer. */
export type SessionUpload = (
  file: Blob & Readonly<{ name: string }>,
  options: Readonly<{
    signal: AbortSignal;
    /** Called while the Computer is starting, before any byte is sent. */
    onStarting: () => void;
  }>,
) => Promise<SavedSessionUpload>;

const startBoundMs = 45_000;
const startPollMs = 1_000;
const busyBoundMs = 120_000;
const busyPollMs = 2_000;
const nameAttempts = 3;
/** Files sent at once; the rest wait here, not against the host's limits. */
const sendingAtOnce = 2;

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener("abort", abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      reject(new SessionUploadError("connection"));
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function refusal(response: Response): Promise<SessionUploadError> {
  const body = decodeFailure(await response.text());
  if (body._tag === "Some")
    return new SessionUploadError(body.value.error, body.value.reason);
  // A file past the chat limit is never sent, so a 413 in other words is an
  // older page's own limit: reloading it is what helps.
  return new SessionUploadError(
    response.status === 401 || response.status === 403
      ? "not_allowed"
      : response.status === 413
        ? "connection"
        : "unavailable",
  );
}

/** At most `limit` holders; `take` resolves with the call that gives back. */
function turns(limit: number) {
  let held = 0;
  const waiting: (() => void)[] = [];
  const give = () => {
    const next = waiting.shift();
    if (next === undefined) held -= 1;
    else next();
  };
  return (signal: AbortSignal): Promise<() => void> =>
    new Promise((resolve, reject) => {
      const start = () => {
        signal.removeEventListener("abort", leave);
        resolve(give);
      };
      function leave() {
        waiting.splice(waiting.indexOf(start), 1);
        reject(new SessionUploadError("connection"));
      }
      if (signal.aborted) reject(new SessionUploadError("connection"));
      else if (held < limit) {
        held += 1;
        start();
      } else {
        waiting.push(start);
        signal.addEventListener("abort", leave, { once: true });
      }
    });
}

/** The upload of one remotely hosted Session, at its own address. */
export function remoteSessionUpload(
  url: string,
  fetch: typeof globalThis.fetch,
): SessionUpload {
  const send = async (input: RequestInit): Promise<Response> => {
    try {
      return await fetch(url, input);
    } catch (cause) {
      throw new SessionUploadError("connection", undefined, { cause });
    }
  };
  /** Wait for the Computer before sending bytes that would have to be resent. */
  const ready = async (signal: AbortSignal, onStarting: () => void) => {
    const startedAt = Date.now();
    for (;;) {
      const response = await send({ method: "GET", signal });
      if (response.ok) return;
      const failed = await refusal(response);
      const waited = Date.now() - startedAt;
      if (failed.code === "starting" && waited + startPollMs <= startBoundMs) {
        onStarting();
        await pause(startPollMs, signal);
      } else if (failed.code === "busy" && waited + busyPollMs <= busyBoundMs)
        await pause(busyPollMs, signal);
      else throw failed;
    }
  };
  const transfer: SessionUpload = async (file, { signal, onStarting }) => {
    await ready(signal, onStarting);
    const startedAt = Date.now();
    for (let conflicts = 1; ;) {
      const response = await send({
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          [sessionUploadNameHeader]: encodeURIComponent(file.name),
        },
        body: file,
        signal,
      });
      if (response.ok) return decodeSaved(await response.text());
      const failed = await refusal(response);
      if (failed.code === "conflict" && conflicts < nameAttempts)
        conflicts += 1;
      else if (
        failed.code === "busy" &&
        Date.now() - startedAt + busyPollMs <= busyBoundMs
      ) {
        await pause(busyPollMs, signal);
        await ready(signal, onStarting);
      } else throw failed;
    }
  };
  const turn = turns(sendingAtOnce);
  return async (file, options) => {
    if (file.size > maximumSessionUploadBytes)
      throw new SessionUploadError("too_large");
    const give = await turn(options.signal);
    try {
      return await transfer(file, options);
    } finally {
      give();
    }
  };
}
