import {
  authorMeta,
  isChannelParty,
  messageAuthor,
  FungiMessageMetaSchema,
} from "@fungi.computer/agar/agents";
import {
  assistantTextBlocks,
  textWriter,
} from "@fungi.computer/mule/assistant-text";
import type {
  PromptDelivery,
  SessionPendingPrompt,
  SessionSnapshot,
} from "./client.js";

/** The host decides which Agent work may be delivered to this participant. */
export type ParticipantPolicy = Readonly<{
  /** Whether this Session command is current for the participant. */
  turnIsCurrent: (sessionId: string, commandId: string) => boolean;
  /** Whether this participant may receive the addressed Agent reply. */
  deliverAgentReply: (
    sessionId: string,
    commandId: string,
    reply: Readonly<{ kind: "message"; messageId: string }>,
  ) => boolean;
}>;

/** Filter participant delivery only; the holder's stored Session is unchanged. */
export function participantSnapshot(
  snapshot: SessionSnapshot,
  owner: ParticipantPolicy,
): SessionSnapshot {
  const active =
    "commandId" in snapshot.activity.queue &&
    owner.turnIsCurrent(snapshot.sessionId, snapshot.activity.queue.commandId);
  return {
    ...snapshot,
    messages: snapshot.messages.filter(
      ({ id, commandId, value }) =>
        value.role !== "assistant" ||
        value.provider === "operator" ||
        (commandId !== null &&
          owner.deliverAgentReply(snapshot.sessionId, commandId, {
            kind: "message",
            messageId: id,
          })),
    ),
    progress: active ? snapshot.progress : null,
    activity: active
      ? snapshot.activity
      : {
          ...snapshot.activity,
          queue: { state: "idle" },
          cancellationRequested: false,
          activeTool: null,
          retry: null,
          lastModelChoiceSequence: null,
          compaction: null,
        },
  };
}

/** What a visitor may see of their own conversation Session. */
export type VisitorView = Readonly<{
  status: "idle" | "working";
  lines: readonly Readonly<{
    id: string;
    from: "visitor" | "agent" | "operator";
    text: string;
  }>[];
  progress: string | null;
}>;

/** One visitor-visible line without internal attribution or tool metadata. */
export type VisitorLine = VisitorView["lines"][number];

/** Public pending facts exclude the host's private metadata and admission origin. */
export type VisitorPendingPrompt = Pick<
  SessionPendingPrompt,
  "commandId" | "requestId" | "text" | "images"
> &
  Readonly<{ delivery: PromptDelivery }>;

function sourceRequestId(
  meta: SessionSnapshot["messages"][number]["meta"],
): string {
  const parsed = FungiMessageMetaSchema.parse(meta);
  if (parsed.sourceRequestId === undefined)
    throw new Error("Visitor entry is missing its original request identity");
  return parsed.sourceRequestId;
}

/** Project one owner-selected prompt without exposing host identity or correlation metadata. */
export function visitorPendingPrompt(
  prompt: SessionPendingPrompt,
  visitorId: string,
): VisitorPendingPrompt {
  if (!isChannelParty(messageAuthor(prompt.meta), "visitor", visitorId))
    throw new Error("Visitor pending lookup returned another author's prompt");
  const projected: VisitorPendingPrompt = {
    commandId: prompt.commandId,
    requestId: sourceRequestId(prompt.meta),
    text: prompt.text,
    // A host sends only the closed list. A delivery it cannot place waits its turn.
    delivery: prompt.delivery === "unknown" ? "followUp" : prompt.delivery,
  };
  if (prompt.images !== undefined)
    return { ...projected, images: prompt.images };
  return projected;
}

function userText(
  value: Extract<
    SessionSnapshot["messages"][number]["value"],
    { role: "user" }
  >,
): string {
  return Array.isArray(value.content)
    ? value.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("")
    : value.content;
}

function visitorCommands(
  snapshot: SessionSnapshot,
  visitorId: string,
): ReadonlySet<string> {
  const commands = new Set<string>();
  for (const message of snapshot.messages)
    if (
      message.value.role === "user" &&
      isChannelParty(messageAuthor(message.meta), "visitor", visitorId) &&
      message.commandId !== null
    )
      commands.add(message.commandId);
  for (const prompt of snapshot.pending.prompts)
    if (isChannelParty(messageAuthor(prompt.meta), "visitor", visitorId))
      commands.add(prompt.commandId);
  return commands;
}

function visibleMessages(
  snapshot: SessionSnapshot,
  visitorId: string,
): SessionSnapshot["messages"] {
  const commands = visitorCommands(snapshot, visitorId);
  return snapshot.messages.filter(({ commandId, value, meta }) =>
    value.role === "user"
      ? isChannelParty(messageAuthor(meta), "visitor", visitorId)
      : value.role === "assistant" &&
        (value.provider === "operator" ||
          (commandId !== null && commands.has(commandId))),
  );
}

type SessionMessage = SessionSnapshot["messages"][number];
type AssistantValue = Extract<SessionMessage["value"], { role: "assistant" }>;
type TextPart = Extract<AssistantValue["content"][number], { type: "text" }>;

/** All an outsider learns about a failure; the reason is for the Agent's members. */
export const visitorFailureLine =
  "The Agent could not answer this. Please try again later.";

/** A failed reply, or one whose words are the host's, however it ended. */
function isFailedReply(value: AssistantValue): boolean {
  return (
    value.provider !== "operator" &&
    (value.stopReason === "error" || textWriter(value) === "host")
  );
}

/**
 * The only text of an Agent or operator reply that may leave for a visitor;
 * every visitor view takes it from here. A failed reply keeps only what is
 * known to be the model's, and says that it failed once its run has ended
 * without another reply.
 */
function visitorReplyText(
  snapshot: SessionSnapshot,
  { id, commandId }: SessionMessage,
  value: AssistantValue,
): TextPart[] {
  const text = value.content.filter((part) => part.type === "text");
  if (!isFailedReply(value)) return text;
  const written = textWriter(value) === "model" ? text : [];
  const { queue } = snapshot.activity;
  // In a state it does not know, only the run's own ending says it is over.
  const running =
    "commandId" in queue
      ? queue.commandId === commandId
      : queue.state === "unknown" &&
        !snapshot.terminals.some((run) => run.commandId === commandId);
  const last = snapshot.messages.findLast(
    (message) =>
      message.value.role === "assistant" && message.commandId === commandId,
  );
  if (running || last?.id !== id) return written;
  const answered = written.some((part) => part.text.trim() !== "");
  return [
    ...written,
    {
      type: "text",
      text: answered ? `\n\n${visitorFailureLine}` : visitorFailureLine,
    },
  ];
}

/**
 * Another Session as an Agent may read it while it answers an outsider: that
 * each failure happened, never why. Everything else stays as it was read.
 */
export function withoutFailureReasons(
  snapshot: SessionSnapshot,
): SessionSnapshot {
  const { retry } = snapshot.activity;
  return {
    ...snapshot,
    messages: snapshot.messages.map((message) => {
      const { value } = message;
      if (value.role !== "assistant") return message;
      const reply = {
        ...value,
        content: isFailedReply(value)
          ? [
              ...value.content.filter((part) => part.type !== "text"),
              ...visitorReplyText(snapshot, message, value),
            ]
          : value.content,
      };
      delete reply.errorMessage;
      delete reply.providerError;
      delete reply.modelFailure;
      delete reply.diagnostics;
      return { ...message, value: reply };
    }),
    // The metadata of a cancellation names the member who cancelled.
    terminals: snapshot.terminals.map(({ commandId, outcome, sequence }) => ({
      commandId,
      outcome,
      sequence,
      diagnostic: null,
    })),
    ...(snapshot.compactionNotices !== undefined && {
      compactionNotices: snapshot.compactionNotices.map((notice) => ({
        ...notice,
        diagnostic: null,
      })),
    }),
    activity: {
      ...snapshot.activity,
      retry:
        retry === null ? null : { ...retry, errorMessage: "Chat is retrying" },
    },
  };
}

/** Visitor-scoped Session facts use the visitor's public address, never the internal Session ID. */
export function visitorSnapshot(
  snapshot: SessionSnapshot,
  visitorId: string,
): SessionSnapshot {
  const commands = visitorCommands(snapshot, visitorId);
  const messages: SessionMessage[] = [];
  for (const source of visibleMessages(snapshot, visitorId)) {
    const { id, sequence, commandId, value, meta } = source;
    if (value.role === "user") {
      messages.push({
        id,
        sequence,
        commandId,
        requestId: sourceRequestId(meta),
        value: {
          role: "user",
          content: userText(value),
          timestamp: value.timestamp,
        },
      });
    } else if (value.role === "assistant") {
      const content = visitorReplyText(snapshot, source, value);
      // A failed attempt that wrote nothing is not a reply.
      if (isFailedReply(value) && content.length === 0) continue;
      const message: SessionMessage = {
        id,
        sequence,
        commandId,
        value: {
          role: "assistant",
          content,
          api: "visitor",
          provider: "visitor",
          model: "visitor",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          stopReason: value.stopReason,
          timestamp: value.timestamp,
        },
      };
      messages.push(
        value.provider === "operator"
          ? {
              ...message,
              // A visitor never sees which member answered.
              meta: authorMeta({
                kind: "system",
                id: "channel-operator",
                name: "A person from the team",
              }),
            }
          : message,
      );
    }
  }
  const ownWork =
    "commandId" in snapshot.activity.queue &&
    commands.has(snapshot.activity.queue.commandId);
  const pendingPrompts = snapshot.pending.prompts
    .filter(({ meta }) =>
      isChannelParty(messageAuthor(meta), "visitor", visitorId),
    )
    .map((prompt) => visitorPendingPrompt(prompt, visitorId));
  const projected: SessionSnapshot = {
    sessionId: visitorId,
    cursor: snapshot.cursor,
    hasMore: snapshot.hasMore,
    messages,
    terminals: snapshot.terminals
      .filter(({ commandId }) => commands.has(commandId))
      .map(({ commandId, outcome, sequence }) => ({
        commandId,
        outcome,
        sequence,
        diagnostic: null,
      })),
    pending: {
      total: pendingPrompts.length,
      hasMore: snapshot.pending.hasMore,
      prompts: pendingPrompts,
    },
    activity: {
      queue: !ownWork
        ? { state: "idle" }
        : snapshot.activity.queue.state === "queued"
          ? { ...snapshot.activity.queue, runningWork: null }
          : snapshot.activity.queue,
      cancellationRequested: ownWork && snapshot.activity.cancellationRequested,
      activeTool: null,
      lastModelChoiceSequence: null,
      compaction: null,
      retry:
        !ownWork || snapshot.activity.retry === null
          ? null
          : { ...snapshot.activity.retry, errorMessage: "Chat is retrying" },
    },
    toolOutput: [],
    progress:
      !ownWork || snapshot.progress === null
        ? null
        : {
            ...snapshot.progress,
            thinking: "",
            thinkingOffset: 0,
            thinkingTruncated: false,
          },
    extensions: {},
    attention: [],
  };
  return snapshot.oldestCursor === undefined
    ? projected
    : { ...projected, oldestCursor: snapshot.oldestCursor };
}

/** Project only this visitor's host-attributed prompts, their replies, and explicit operator replies. */
export function visitorView(
  snapshot: SessionSnapshot | null,
  visitorId: string,
): VisitorView {
  if (snapshot === null) return { status: "idle", lines: [], progress: null };
  const lines: VisitorView["lines"][number][] = [];
  for (const source of visibleMessages(snapshot, visitorId)) {
    const { id, value } = source;
    if (value.role === "user") {
      lines.push({
        id,
        from: "visitor",
        text: userText(value),
      });
    } else if (value.role === "assistant") {
      const text = assistantTextBlocks(
        visitorReplyText(snapshot, source, value),
      )
        .join("")
        .trim();
      if (text.length > 0)
        lines.push({
          id,
          from: value.provider === "operator" ? "operator" : "agent",
          text,
        });
    }
  }
  for (const prompt of snapshot.pending.prompts)
    if (isChannelParty(messageAuthor(prompt.meta), "visitor", visitorId))
      lines.push({
        id: `pending:${prompt.commandId}`,
        from: "visitor",
        text: prompt.text,
      });
  const commands = visitorCommands(snapshot, visitorId);
  const working =
    ("commandId" in snapshot.activity.queue &&
      commands.has(snapshot.activity.queue.commandId)) ||
    snapshot.pending.prompts.some(({ meta }) =>
      isChannelParty(messageAuthor(meta), "visitor", visitorId),
    );
  const progress = working ? (snapshot.progress?.text.trim() ?? "") : "";
  return {
    status: working ? "working" : "idle",
    lines,
    progress: progress.length > 0 ? progress : null,
  };
}
