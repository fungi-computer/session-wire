import assert from "node:assert/strict";
import {
  createSessionClient,
  parseSessionCapabilities,
} from "@fungi.computer/session-wire";
import { createSessionHttpRoutes } from "@fungi.computer/session-wire/http";
const flags = {
  deleteSession: false,
  branch: false,
  fork: true,
  title: false,
  modelPreference: false,
  extensions: false,
};
const unused = () => {
  throw new Error("Unrequested operation");
};
const routes = createSessionHttpRoutes(
  unused,
  unused,
  unused,
  unused,
  unused,
  () => Promise.resolve(flags),
);
const agent = createSessionClient({
  baseUrl: "https://agent.example",
  fetch: (input, init) =>
    Promise.resolve(routes.fetch(new globalThis.Request(input, init))),
});
try {
  assert.deepEqual(await agent.capabilities(), flags);
  assert.throws(() => parseSessionCapabilities("{}"));
} finally {
  await agent.close();
}
globalThis.console.log(
  "Session wire packed HTTP/client capability roundtrip passed",
);
