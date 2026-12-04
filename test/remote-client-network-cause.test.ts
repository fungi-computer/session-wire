import { expect, it } from "vitest";

import { createSessionClient } from "@fungi.computer/session-wire/remote-client";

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
