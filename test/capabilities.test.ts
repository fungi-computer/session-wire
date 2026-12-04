import { describe, expect, it } from "vitest";
import {
  createSessionClient,
  parseSessionCapabilities,
  type SessionCapabilities,
} from "../src/client.js";
import { createSessionHttpRoutes } from "../src/http.js";

const limited: SessionCapabilities = {
  deleteSession: false,
  branch: false,
  fork: true,
  title: false,
  modelPreference: false,
  extensions: false,
};

function unused(): never {
  throw new Error("Capability discovery must not open a Session");
}

describe("engine capabilities", () => {
  it("round-trips an engine's actual support without importing Shiitake", async () => {
    const routes = createSessionHttpRoutes(
      unused,
      unused,
      unused,
      unused,
      unused,
      () => Promise.resolve(limited),
    );
    const client = createSessionClient({
      baseUrl: "https://session.example",
      fetch: async (input, init) => routes.fetch(new Request(input, init)),
    });
    try {
      expect(await client.capabilities()).toEqual(limited);
    } finally {
      await client.close();
    }
  });

  it("does not fetch capabilities after the client closes", async () => {
    const client = createSessionClient({
      baseUrl: "https://session.example",
      fetch: unused,
    });
    await client.close();
    await expect(client.capabilities()).rejects.toMatchObject({
      cause: "closed",
    });
  });

  it("reports malformed capabilities through the transport error boundary", async () => {
    const client = createSessionClient({
      baseUrl: "https://session.example",
      fetch: () => Promise.resolve(Response.json({ ...limited, fork: "true" })),
    });
    try {
      await expect(client.capabilities()).rejects.toMatchObject({
        _tag: "ShiitakeError",
      });
    } finally {
      await client.close();
    }
  });

  it("refuses missing, mistyped and undeclared capability fields", () => {
    for (const value of [
      {},
      { ...limited, fork: "true" },
      { ...limited, unknown: true },
    ]) {
      expect(() => parseSessionCapabilities(JSON.stringify(value))).toThrow();
    }
  });
});
