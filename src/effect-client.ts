import { nanoid } from "@fungi.computer/cairn";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { ShiitakeError } from "./errors.js";
import type { ExtensionCommandCallerV0, Json } from "./extensions.js";
import type { ModelPreference } from "./model-preference.js";
import type { SessionAgentEffect, SessionEffect } from "./effect.js";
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
  SessionWatch,
  SessionAgent,
  Session,
} from "./client.js";
/** Run one Session Effect through its sole Promise error adaptation. */
export function runSessionPromise<A, E>(
  effect: Effect.Effect<A, E>,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<A> {
  return Effect.runPromiseExit(effect, options).then((exit) => {
    if (Exit.isSuccess(exit)) return exit.value;

    const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
    const error = failure ?? Cause.squash(exit.cause);
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error)),
    );
  });
}

function observationAsyncIterable<A>(
  stream: Stream.Stream<A, ShiitakeError>,
): AsyncIterable<A> {
  const iterable = Stream.toAsyncIterable(stream);
  return Object.freeze({
    [Symbol.asyncIterator]: (): AsyncIterator<A> => {
      const iterator = iterable[Symbol.asyncIterator]();
      return {
        next: () => iterator.next(),
        return: () =>
          iterator.return?.() ??
          Promise.resolve({ done: true, value: undefined }),
      };
    },
  });
}

function sessionFacade(address: string, session: SessionEffect): Session {
  function command(input: PromptCommand | CompactCommand): Promise<Accepted>;
  function command(
    input: CancelCommand | SendNowCommand,
  ): Promise<CancelResult>;
  function command(
    input: AbortCommand | BranchCommand | OperatorCommand | TitleCommand,
  ): Promise<undefined>;
  function command(input: ForkCommand): Promise<ForkedSession>;
  function command(
    input: SessionCommand,
  ): Promise<Accepted | CancelResult | ForkedSession | undefined>;
  function command(input: SessionCommand) {
    return runSessionPromise(session.command(input));
  }
  return Object.freeze({
    address,
    command,
    withdraw: (requestId: string) =>
      runSessionPromise(session.withdraw(requestId)),
    abort: () => runSessionPromise(session.abort),
    send: (text: string, options?: SendOptions) =>
      runSessionPromise(session.send(text, options)),
    cancel: (input: { commandId: string; onlyIfPending?: boolean }) =>
      runSessionPromise(session.cancel(input)),
    latestPending: () => runSessionPromise(session.latestPending),
    modelPreference: Object.freeze({
      read: (input?: Readonly<{ effective?: boolean }>) =>
        runSessionPromise(
          input?.effective === true
            ? session.modelPreference.effective
            : session.modelPreference.read,
        ),
      set: (preference: ModelPreference | null) =>
        runSessionPromise(session.modelPreference.set(preference)),
    }),
    extension: (extensionId: string) => {
      const extension = session.extension(extensionId);
      return Object.freeze({
        call: (
          command: string,
          input: Json,
          caller?: ExtensionCommandCallerV0,
        ) => runSessionPromise(extension.call(command, input, caller)),
      });
    },
    read: (input) => runSessionPromise(session.read(input)),
    readSettlement: (commandId, options) =>
      runSessionPromise(
        session.readSettlement(commandId, options?.timeoutMs),
        options,
      ),
    subscribe: (input) => observationAsyncIterable(session.subscribe(input)),
    watch: (input) =>
      runSessionPromise(session.watch(input)).then((watch): SessionWatch =>
        Object.freeze({
          snapshot: watch.snapshot,
          changes: observationAsyncIterable(watch.changes),
          close: () => runSessionPromise(watch.close),
        }),
      ),
  });
}

/** Adapt one canonical Effect agent to the ordinary Session interface. */
export function toPromiseAgent(
  agent: SessionAgentEffect,
  suppliedAddress?: string,
): SessionAgent {
  const agentAddress = suppliedAddress ?? `local:${nanoid()}`;
  return Object.freeze({
    capabilities: () => runSessionPromise(agent.capabilities),
    createSession: (requestId) =>
      runSessionPromise(agent.createSession(requestId)),
    deleteSession: (sessionId) =>
      runSessionPromise(agent.deleteSession(sessionId)),
    listSessions: (after) => runSessionPromise(agent.listSessions(after)),
    extensions: Object.freeze({
      list: () => runSessionPromise(agent.extensions.list),
      resume: (extensionId: string) =>
        runSessionPromise(agent.extensions.resume(extensionId)),
      call: (extensionId: string, command: string, input: Json) =>
        runSessionPromise(agent.extensions.call(extensionId, command, input)),
    }),
    session: (sessionId) =>
      sessionFacade(
        `${agentAddress}/sessions/${encodeURIComponent(sessionId)}`,
        agent.session(sessionId),
      ),
    close: () => runSessionPromise(agent.close),
  });
}
