import { parseSessionCapabilities } from "./capabilities.js";
import { remoteSessionUpload } from "./uploads.js";
import { nanoid } from "@fungi.computer/cairn";
import { parseModelPreferenceJson } from "./model-preference.js";
import type { ModelPreference } from "./model-preference.js";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Latch from "effect/Latch";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { sessionSilenceDeadlineMs } from "./session-liveness.js";

import {
  parseAccepted,
  parseCommandSettlement,
  parseWithdrawResult,
  parseCancelResult,
  parseLatestPendingPrompt,
  parseForkedSession,
  parseCreatedSession,
  parseDeletedSession,
  parseExtensionOutput,
  parseExtensionStatus,
  parseExtensionStatuses,
  readSessionFrame,
  type UnknownSessionFrame,
  parseSessionSnapshot,
  parseSessionSummaryPage,
  parseShiitakeError,
} from "./client-wire.js";
import type {
  AbortCommand,
  Accepted,
  BranchCommand,
  OperatorCommand,
  TitleCommand,
  CancelCommand,
  SendNowCommand,
  CancelResult,
  ForkCommand,
  ForkedSession,
  CompactCommand,
  PromptCommand,
  SessionCommand,
  SendOptions,
  SessionFrame,
  SessionSnapshot,
  SessionEventSourceConstructor,
  SessionAgent,
} from "./client.js";
import { ShiitakeError } from "./errors.js";
import type { Json } from "./extensions.js";
import {
  decodeClientReadOptions,
  decodeClientSessionCreationRequestId,
  decodeClientPageCursor,
  decodeClientSessionId,
  decodeClientSubscribeOptions,
} from "./client-boundary.js";
import { toPromiseAgent } from "./effect-client.js";
import type { SessionAgentEffect, SessionEffect } from "./effect.js";

/** Network location of one remotely hosted Session agent. */
export type SessionClientOptions = Readonly<{
  baseUrl: string;
  /** Host-owned HTTP transport, including authenticated internal bindings. */
  fetch?: typeof globalThis.fetch;
  /** Optional runtime EventSource constructor; browsers use the global by default. */
  eventSource?: SessionEventSourceConstructor;
}>;

function unavailable(message = "Remote Session operation is unavailable") {
  return new ShiitakeError("runtime", "unavailable", message);
}

/** What a host answers a page that is behind its Team, at any of its doors. */
const decodeSelectionRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ reason: Schema.Literal("selection_changed") }),
  ),
);
const refusedSelection = Symbol("selection refused");

/**
 * Whether the host turned the request away at its door because the page is
 * behind its Team. Nothing reached the Session, and the host replaces the page.
 */
export function isSelectionRefusal(cause: unknown): boolean {
  return (
    cause instanceof ShiitakeError && cause.underlying === refusedSelection
  );
}

function invalid(message: string) {
  return new ShiitakeError("runtime", "invalid", message);
}

function clientClosedError() {
  return new ShiitakeError("runtime", "closed", "Session client is closed");
}

type RemoteSessionEvent =
  | Readonly<{ kind: "snapshot"; value: SessionSnapshot }>
  | Readonly<{ kind: "frame"; value: SessionFrame }>;

type RawRemoteSessionEvent = Readonly<{
  /** Position in the order of arrival on this stream, from 1. */
  order: number;
  kind: "snapshot" | "frame" | "runtime-error" | "source-error";
  event: Event;
}>;

type ActiveRemoteSource = {
  readonly source: InstanceType<SessionEventSourceConstructor>;
  closed: boolean;
};

const closedEventSourceReadyState = 2;
const decodeEventData = Schema.decodeUnknownSync(Schema.String);

function eventData(event: Event): string {
  if (!(event instanceof MessageEvent))
    throw invalid("Session stream event is invalid");
  return decodeEventData(event.data);
}

/** Least time between two reads that stand in for frames of an unknown kind. */
const unknownFrameReadGapMs = 2_000;

/**
 * What a frame is read as. A frame of a kind this client does not know that names
 * no history cursor says something that passes, and is left out. One that does
 * may change the saved conversation, so the owner is asked for it as it is now.
 *
 * The read answers every such frame that had arrived before it began, and two
 * reads keep a gap, so a host that sends many of them cannot make a client read
 * in a loop.
 *
 * Every other frame that had arrived by then is left out too: applied after the
 * read, it would put back what it said before. No saved message is lost by that:
 * the owner makes a frame from the same store that it answers the read from, so
 * the answer is at least as new, and what is older than the answered page is
 * read by paging back. A frame that arrives after the read began is applied, even
 * if the answer already holds it: every change has its own frame, so the last
 * one applied is the newest.
 */
function currentFrames(
  read: Effect.Effect<SessionSnapshot, ShiitakeError>,
  received: () => number,
) {
  let covered = 0;
  let readAt: number | undefined;
  return (order: number, frame: SessionFrame | UnknownSessionFrame) =>
    Effect.gen(function* () {
      if (order <= covered || (frame.kind === "unknown" && !frame.durable))
        return { kind: "heartbeat" } satisfies SessionFrame;
      if (frame.kind !== "unknown") return frame;
      if (readAt !== undefined) {
        const since = (yield* Clock.currentTimeMillis) - readAt;
        yield* Effect.sleep(Math.max(0, unknownFrameReadGapMs - since));
      }
      covered = received();
      readAt = yield* Clock.currentTimeMillis;
      const baseline = yield* read;
      return {
        kind: "reset",
        reason: "history_unavailable",
        cursor: baseline.cursor,
        baseline,
      } satisfies SessionFrame;
    });
}

function decodeRemoteEvent(
  input: RawRemoteSessionEvent,
  currentFrame: ReturnType<typeof currentFrames>,
): Effect.Effect<RemoteSessionEvent, ShiitakeError> {
  if (input.kind === "source-error")
    return Effect.fail(unavailable("Session stream is unavailable"));
  if (input.kind === "snapshot")
    return Effect.try({
      try: () => ({
        kind: "snapshot" as const,
        value: parseSessionSnapshot(eventData(input.event)),
      }),
      catch: () => invalid("Session snapshot is invalid"),
    });
  if (input.kind === "frame")
    return Effect.try({
      try: () => readSessionFrame(eventData(input.event)),
      catch: () => invalid("Session frame is invalid"),
    }).pipe(
      Effect.flatMap((frame) => currentFrame(input.order, frame)),
      Effect.map((value) => ({ kind: "frame" as const, value })),
    );
  return Effect.try({
    try: () => parseShiitakeError(eventData(input.event)),
    catch: () => invalid("Session runtime error is invalid"),
  }).pipe(Effect.flatMap(Effect.fail));
}

function closeRemoteSource(
  active: ActiveRemoteSource,
  sources: Set<ActiveRemoteSource>,
): Effect.Effect<void> {
  return Effect.sync(() => {
    if (active.closed) return;
    active.closed = true;
    sources.delete(active);
    active.source.close();
  });
}

function remoteEvents(
  url: string,
  clientClosed: Latch.Latch,
  sources: Set<ActiveRemoteSource>,
  eventSource: SessionEventSourceConstructor | undefined,
  read: Effect.Effect<SessionSnapshot, ShiitakeError>,
): Stream.Stream<RemoteSessionEvent, ShiitakeError> {
  let received = 0;
  const currentFrame = currentFrames(read, () => received);
  return Stream.callback<RawRemoteSessionEvent, ShiitakeError>(
    (queue) =>
      Effect.acquireRelease(
        Effect.try({
          try: () => {
            const constructor = eventSource ?? EventSource;
            const active: ActiveRemoteSource = {
              source: new constructor(url),
              closed: false,
            };
            const emit = (
              kind: RawRemoteSessionEvent["kind"],
              event: Event,
            ): void => {
              received += 1;
              if (!Queue.offerUnsafe(queue, { order: received, kind, event })) {
                // A dropped frame breaks this watch's ordering. Fail instead
                // of delivering an incomplete history to the client.
                Queue.failCauseUnsafe(
                  queue,
                  Cause.fail(unavailable("Session stream client fell behind")),
                );
                Effect.runSync(closeRemoteSource(active, sources));
              }
            };
            active.source.addEventListener("snapshot", (event) => {
              emit("snapshot", event);
            });
            active.source.addEventListener("frame", (event) => {
              emit("frame", event);
            });
            active.source.addEventListener("runtime-error", (event) => {
              emit("runtime-error", event);
            });
            active.source.addEventListener("error", (event) => {
              if (active.source.readyState === closedEventSourceReadyState)
                emit("source-error", event);
            });
            sources.add(active);
            return active;
          },
          catch: () => unavailable("Session stream could not open"),
        }),
        (active) => closeRemoteSource(active, sources),
      ),
    { bufferSize: 256, strategy: "dropping" },
  ).pipe(
    Stream.mapEffect((event) => decodeRemoteEvent(event, currentFrame)),
    Stream.timeoutOrElse({
      duration: sessionSilenceDeadlineMs,
      orElse: () =>
        Stream.fail(
          unavailable(
            "Connected, but nothing is arriving. Fungi may be busy; wait a moment",
          ),
        ),
    }),
    Stream.interruptWhen(clientClosed.await),
  );
}

function sessionUrl(baseUrl: string, sessionId: string): string {
  return `${baseUrl}/sessions/${encodeURIComponent(sessionId)}`;
}

function subscriptionEventsPath(
  eventsUrl: string,
  after: string | undefined,
  includeSandboxFailures = false,
): string {
  const query = new URLSearchParams({ mode: "subscribe" });
  if (after !== undefined) query.set("after", after);
  if (includeSandboxFailures) query.set("includeSandboxFailures", "true");
  return `${eventsUrl}?${query.toString()}`;
}

function remoteFrames(
  url: string,
  clientClosed: Latch.Latch,
  sources: Set<ActiveRemoteSource>,
  eventSource: SessionEventSourceConstructor | undefined,
  read: Effect.Effect<SessionSnapshot, ShiitakeError>,
): Stream.Stream<SessionFrame, ShiitakeError> {
  return remoteEvents(url, clientClosed, sources, eventSource, read).pipe(
    Stream.mapEffect((event) =>
      event.kind === "frame"
        ? Effect.succeed(event.value)
        : Effect.fail(invalid("Session subscription received a snapshot")),
    ),
  );
}

function openRemoteWatch(
  url: string,
  scopes: Set<Scope.Closeable>,
  ensureOpen: Effect.Effect<void, ShiitakeError>,
  clientClosed: Latch.Latch,
  sources: Set<ActiveRemoteSource>,
  eventSource: SessionEventSourceConstructor | undefined,
  read: Effect.Effect<SessionSnapshot, ShiitakeError>,
) {
  return Effect.gen(function* () {
    yield* ensureOpen;
    const watchClosed = yield* Latch.make(false);
    const scope = yield* Scope.make();
    yield* Effect.sync(() => scopes.add(scope));
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        scopes.delete(scope);
      }),
    );

    const opened = yield* Effect.exit(
      remoteEvents(url, clientClosed, sources, eventSource, read).pipe(
        Stream.peel(Sink.head()),
        Scope.provide(scope),
      ),
    );
    if (Exit.isFailure(opened)) {
      yield* Scope.close(scope, opened);
      return yield* Effect.failCause(opened.cause);
    }

    const [first, remaining] = opened.value;
    if (Option.isNone(first) || first.value.kind !== "snapshot") {
      const error = invalid("Session stream did not begin with a snapshot");
      yield* Scope.close(scope, Exit.fail(error));
      return yield* Effect.fail(error);
    }

    const changes = remaining.pipe(
      Stream.mapEffect((event) =>
        event.kind === "frame"
          ? Effect.succeed(event.value)
          : Effect.succeed<SessionFrame>({
              kind: "reset",
              reason: "history_unavailable",
              cursor: event.value.cursor,
              baseline: event.value,
            }),
      ),
      Stream.interruptWhen(watchClosed.await),
      Stream.catchCause((cause) =>
        watchClosed.isOpen() && Cause.hasInterruptsOnly(cause)
          ? Stream.empty
          : Stream.failCause(cause),
      ),
    );
    return Object.freeze({
      snapshot: first.value.value,
      changes,
      close: watchClosed.open.pipe(
        Effect.andThen(Scope.close(scope, Exit.void)),
      ),
    });
  });
}

function parseResponse<A>(
  send: (signal: AbortSignal) => Promise<
    Readonly<{
      ok: boolean;
      status?: number;
      text: () => Promise<string>;
    }>
  >,
  parse: (body: string) => A,
  description: string,
): Effect.Effect<A, ShiitakeError> {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await send(signal);
      return { response, body: await response.text() };
    },
    catch: (cause) =>
      new ShiitakeError(
        "runtime",
        "unavailable",
        `${description} request failed: ${cause instanceof Error ? cause.message : "the connection was lost"}`,
        undefined,
        cause,
      ),
  }).pipe(
    Effect.flatMap(({ response, body }) => {
      if (!response.ok && Option.isSome(decodeSelectionRefusal(body)))
        return Effect.fail(
          new ShiitakeError(
            "runtime",
            "unavailable",
            "Fungi was updated",
            undefined,
            refusedSelection,
          ),
        );
      if (!response.ok)
        return Effect.try({
          try: () => parseShiitakeError(body),
          // A 503 with no words of its own is a server that is restarting.
          catch: () =>
            response.status === 503
              ? new ShiitakeError(
                  "runtime",
                  "unavailable",
                  description === "Command"
                    ? "Fungi's server was restarting. Your message is kept, so send it again"
                    : "Fungi's server was restarting. Try again",
                )
              : invalid(`${description} error response is invalid`),
        }).pipe(Effect.flatMap(Effect.fail));
      return Effect.try({
        try: () => parse(body),
        catch: () => invalid(`${description} response is invalid`),
      });
    }),
  );
}

function makeRemoteEffectAgent(
  options: SessionClientOptions,
): SessionAgentEffect {
  const baseUrl = options.baseUrl.replace(/\/+$/u, "");
  const fetch = options.fetch ?? globalThis.fetch;
  const scopes = new Set<Scope.Closeable>();
  const sources = new Set<ActiveRemoteSource>();
  const clientClosed = Latch.makeUnsafe(false);
  let closed = false;

  const ensureOpen = Effect.suspend(() =>
    closed ? Effect.fail(clientClosedError()) : Effect.void,
  );

  const request = <A>(
    send: (signal: AbortSignal) => Promise<
      Readonly<{
        ok: boolean;
        status?: number;
        text: () => Promise<string>;
      }>
    >,
    parse: (body: string) => A,
    description: string,
  ): Effect.Effect<A, ShiitakeError> =>
    Effect.raceFirst(
      parseResponse(send, parse, description),
      clientClosed.await.pipe(Effect.andThen(Effect.fail(clientClosedError()))),
    );

  /** The one generic extension command fetcher (session or agent scope). */
  const callExtension = (url: string, input: Json) =>
    ensureOpen.pipe(
      Effect.andThen(
        request(
          (signal) =>
            fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(input),
              signal,
            }),
          parseExtensionOutput,
          "Extension command",
        ),
      ),
    );

  const session = (sessionIdInput: string): SessionEffect => {
    const sessionId = decodeClientSessionId(sessionIdInput);
    const addressedUrl = sessionUrl(baseUrl, sessionId);
    const eventsUrl = `${addressedUrl}/events`;
    const readSnapshot = ({
      limit,
      before,
      includeSandboxFailures,
    }: ReturnType<typeof decodeClientReadOptions>) => {
      const params = new URLSearchParams({ limit: String(limit) });
      if (before !== undefined) params.set("before", before);
      if (includeSandboxFailures === true)
        params.set("includeSandboxFailures", "true");
      return request(
        (signal) => fetch(`${addressedUrl}?${params.toString()}`, { signal }),
        parseSessionSnapshot,
        "Session read",
      );
    };
    /** The conversation as it is now, for a stream with the same options. */
    const readNow = (includeSandboxFailures: boolean) =>
      readSnapshot(decodeClientReadOptions({ includeSandboxFailures }));
    function command(
      input: PromptCommand | CompactCommand,
    ): Effect.Effect<Accepted, ShiitakeError>;
    function command(
      input: CancelCommand | SendNowCommand,
    ): Effect.Effect<CancelResult, ShiitakeError>;
    function command(
      input: AbortCommand | BranchCommand | OperatorCommand | TitleCommand,
    ): Effect.Effect<undefined, ShiitakeError>;
    function command(
      input: ForkCommand,
    ): Effect.Effect<ForkedSession, ShiitakeError>;
    function command(
      input: SessionCommand,
    ): Effect.Effect<
      Accepted | CancelResult | ForkedSession | undefined,
      ShiitakeError
    >;
    function command(
      input: SessionCommand,
    ): Effect.Effect<
      Accepted | CancelResult | ForkedSession | undefined,
      ShiitakeError
    > {
      return ensureOpen.pipe(
        Effect.andThen(
          request<Accepted | CancelResult | ForkedSession | undefined>(
            (signal) =>
              fetch(`${addressedUrl}/command`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ command: input }),
                signal,
              }),
            input.type === "prompt" || input.type === "compact"
              ? parseAccepted
              : input.type === "cancel" || input.type === "send_now"
                ? parseCancelResult
                : input.type === "fork"
                  ? parseForkedSession
                  : () => undefined,
            "Command",
          ),
        ),
      );
    }
    return Object.freeze({
      command,
      withdraw: (requestId: string) =>
        ensureOpen.pipe(
          Effect.andThen(
            request(
              (signal) =>
                fetch(`${addressedUrl}/withdraw`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ requestId }),
                  signal,
                }),
              parseWithdrawResult,
              "Request withdrawal",
            ),
          ),
        ),
      abort: command({ type: "abort" }),
      send: (text: string, sendOptions?: SendOptions) =>
        Effect.sync(() => sendOptions?.requestId ?? nanoid()).pipe(
          Effect.flatMap((requestId) => {
            const prompt: PromptCommand = {
              type: "prompt",
              delivery: sendOptions?.delivery ?? "steer",
              requestId,
              text,
            };
            return command(
              sendOptions?.images === undefined
                ? prompt
                : { ...prompt, images: sendOptions.images },
            ).pipe(
              Effect.mapError((error) =>
                error.requestId === requestId
                  ? error
                  : new ShiitakeError(
                      error.boundary,
                      error.cause,
                      error.message,
                      requestId,
                    ),
              ),
            );
          }),
        ),
      cancel: (input: { commandId: string; onlyIfPending?: boolean }) =>
        command({ type: "cancel", ...input }),
      latestPending: ensureOpen.pipe(
        Effect.andThen(
          request(
            (signal) => fetch(`${addressedUrl}/pending/latest`, { signal }),
            parseLatestPendingPrompt,
            "Newest pending prompt",
          ),
        ),
      ),
      modelPreference: Object.freeze({
        effective: ensureOpen.pipe(
          Effect.andThen(
            request(
              (signal) =>
                fetch(`${addressedUrl}/model-preference?effective=true`, {
                  signal,
                }),
              parseModelPreferenceJson,
              "Effective model read",
            ),
          ),
        ),
        read: ensureOpen.pipe(
          Effect.andThen(
            request(
              (signal) => fetch(`${addressedUrl}/model-preference`, { signal }),
              parseModelPreferenceJson,
              "Model preference read",
            ),
          ),
        ),
        set: (preference: ModelPreference | null) =>
          ensureOpen.pipe(
            Effect.andThen(
              request(
                (signal) =>
                  fetch(`${addressedUrl}/model-preference`, {
                    signal,
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(preference),
                  }),
                () => undefined,
                "Model preference set",
              ),
            ),
          ),
      }),
      extension: (extensionId: string) =>
        Object.freeze({
          call: (command: string, input: Json) =>
            callExtension(
              `${addressedUrl}/extensions/${encodeURIComponent(extensionId)}/commands/${encodeURIComponent(command)}`,
              input,
            ),
        }),
      read: (input) =>
        ensureOpen.pipe(
          Effect.andThen(
            Effect.try({
              try: () => decodeClientReadOptions(input),
              catch: (error) =>
                error instanceof ShiitakeError
                  ? error
                  : invalid("Read options are invalid"),
            }),
          ),
          Effect.flatMap(readSnapshot),
        ),
      readSettlement: (commandId, timeoutMs = 0) =>
        ensureOpen.pipe(
          Effect.andThen(
            request(
              (signal) =>
                fetch(
                  `${addressedUrl}/settlement?${new URLSearchParams({
                    commandId,
                    timeoutMs: String(timeoutMs),
                  }).toString()}`,
                  { signal },
                ),
              parseCommandSettlement,
              "Command settlement",
            ),
          ),
        ),
      subscribe: (input) =>
        Stream.unwrap(
          ensureOpen.pipe(
            Effect.andThen(
              Effect.try({
                try: () => decodeClientSubscribeOptions(input),
                catch: (error) =>
                  error instanceof ShiitakeError
                    ? error
                    : invalid("Subscribe options are invalid"),
              }),
            ),
            Effect.map(({ after, includeSandboxFailures }) =>
              remoteFrames(
                subscriptionEventsPath(
                  eventsUrl,
                  after,
                  includeSandboxFailures === true,
                ),
                clientClosed,
                sources,
                options.eventSource,
                readNow(includeSandboxFailures === true),
              ),
            ),
          ),
        ),
      watch: (input) =>
        openRemoteWatch(
          input?.includeSandboxFailures === true
            ? `${eventsUrl}?includeSandboxFailures=true`
            : eventsUrl,
          scopes,
          ensureOpen,
          clientClosed,
          sources,
          options.eventSource,
          readNow(input?.includeSandboxFailures === true),
        ),
    });
  };

  return Object.freeze({
    capabilities: ensureOpen.pipe(
      Effect.andThen(
        request(
          (signal) => fetch(`${baseUrl}/capabilities`, { signal }),
          parseSessionCapabilities,
          "Agent capabilities",
        ),
      ),
    ),
    createSession: (requestIdInput) =>
      ensureOpen.pipe(
        Effect.flatMap(() => {
          const requestId = decodeClientSessionCreationRequestId({
            requestId: requestIdInput,
          });
          return request(
            (signal) =>
              fetch(`${baseUrl}/sessions`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ requestId }),
                signal,
              }),
            parseCreatedSession,
            "Session creation",
          );
        }),
      ),
    deleteSession: (sessionIdInput: string) =>
      ensureOpen.pipe(
        Effect.flatMap(() => {
          const sessionId = decodeClientSessionId(sessionIdInput);
          return request(
            (signal) =>
              fetch(`${baseUrl}/sessions/${encodeURIComponent(sessionId)}`, {
                method: "DELETE",
                signal,
              }),
            parseDeletedSession,
            "Session deletion",
          );
        }),
      ),
    listSessions: (after?: string) =>
      ensureOpen.pipe(
        Effect.flatMap(() => {
          const query = new URLSearchParams();
          if (after !== undefined)
            query.set("after", decodeClientPageCursor(after));
          const suffix = query.size === 0 ? "" : `?${query.toString()}`;
          return request(
            (signal) => fetch(`${baseUrl}/sessions${suffix}`, { signal }),
            parseSessionSummaryPage,
            "Session discovery",
          );
        }),
      ),
    extensions: Object.freeze({
      list: ensureOpen.pipe(
        Effect.andThen(
          request(
            (signal) => fetch(`${baseUrl}/extensions`, { signal }),
            parseExtensionStatuses,
            "Extension list",
          ),
        ),
      ),
      resume: (extensionId: string) =>
        ensureOpen.pipe(
          Effect.andThen(
            request(
              (signal) =>
                fetch(
                  `${baseUrl}/extensions/${encodeURIComponent(extensionId)}/resume`,
                  { method: "POST", signal },
                ),
              parseExtensionStatus,
              "Extension resume",
            ),
          ),
        ),
      call: (extensionId: string, command: string, input: Json) =>
        callExtension(
          `${baseUrl}/extensions/${encodeURIComponent(extensionId)}/commands/${encodeURIComponent(command)}`,
          input,
        ),
    }),
    session,
    close: Effect.suspend(() => {
      if (closed) return Effect.void;
      closed = true;
      return clientClosed.open.pipe(
        Effect.andThen(
          Effect.forEach(
            [...scopes],
            (scope) => Scope.close(scope, Exit.void),
            { discard: true },
          ),
        ),
        Effect.andThen(
          Effect.forEach(
            [...sources],
            (active) => closeRemoteSource(active, sources),
            { discard: true },
          ),
        ),
      );
    }),
  });
}

/** Connect to a remotely hosted Shiitake agent. */
export function createSessionClient(
  options: SessionClientOptions,
): SessionAgent {
  const baseUrl = options.baseUrl.replace(/\/+$/u, "");
  const fetch = options.fetch ?? globalThis.fetch;
  const agent = toPromiseAgent(makeRemoteEffectAgent(options), baseUrl);
  return Object.freeze({
    ...agent,
    session: (sessionId: string) => {
      const session = agent.session(sessionId);
      return Object.freeze({
        ...session,
        uploads: async () =>
          (await agent.capabilities()).fileUploads === true
            ? remoteSessionUpload(
                `${sessionUrl(baseUrl, sessionId)}/uploads`,
                fetch,
              )
            : null,
      });
    },
  });
}
