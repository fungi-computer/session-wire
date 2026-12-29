import { expect, it } from "vitest";

import {
  createSessionClient,
  isSelectionRefusal,
} from "@fungi.computer/session-wire";

it("a request that never reached the Hub names the network's own error", async () => {
  const client = createSessionClient({
    baseUrl: "http://fixture.test",
    fetch: () => Promise.reject(new TypeError("net::ERR_NETWORK_CHANGED")),
  });
  try {
    await expect(client.session("lost").read()).rejects.toThrow(
      /request failed: net::ERR_NETWORK_CHANGED/u,
    );
  } finally {
    await client.close();
  }
});

it("tells a request refused at the host's door from a failed one", async () => {
  const client = createSessionClient({
    baseUrl: "http://fixture.test",
    fetch: () =>
      Promise.resolve(
        Response.json(
          { reason: "selection_changed", retryable: false },
          { status: 409 },
        ),
      ),
  });
  try {
    const refused: unknown = await client
      .session("moved")
      .command({
        type: "prompt",
        delivery: "steer",
        requestId: "request-1",
        text: "Water the ferns",
      })
      .catch((cause: unknown) => cause);
    expect(isSelectionRefusal(refused)).toBe(true);
    expect(isSelectionRefusal(new Error("Fungi was updated"))).toBe(false);
  } finally {
    await client.close();
  }
});
