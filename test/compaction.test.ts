import { expect, it } from "vitest";
import { parseSessionSnapshot } from "../src/client.js";

it("preserves unknown counts, Pi context and retained assistant failure facts", () => {
  const snapshot = {
    sessionId: "neutral-session",
    cursor: null,
    hasMore: false,
    messages: [
      {
        id: "context",
        sequence: 1,
        commandId: null,
        value: { role: "system", content: "Context", timestamp: 1 },
      },
      {
        id: "failed-turn",
        sequence: 2,
        commandId: "prompt",
        value: {
          role: "assistant",
          content: [],
          api: "pi",
          provider: "fixture",
          model: "fixture",
          timestamp: 2,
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
          stopReason: "error",
          modelFailure: {
            provider: "fixture",
            cause: { code: "provider_unavailable" },
          },
          providerError: "Provider is temporarily unavailable",
        },
      },
    ],
    terminals: [],
    pending: { total: 0, prompts: [], hasMore: false },
    activity: {
      queue: { state: "idle" },
      cancellationRequested: false,
      retry: null,
      activeTool: null,
      lastModelChoiceSequence: null,
      compaction: null,
    },
    progress: null,
    toolOutput: [],
    extensions: {},
    attention: [],
    compactions: [
      {
        id: "compacted",
        sequence: 3,
        at: 3,
        tokensBefore: null,
        tokensAfter: null,
        trigger: null,
      },
    ],
  };
  expect(parseSessionSnapshot(JSON.stringify(snapshot))).toEqual(snapshot);
});
