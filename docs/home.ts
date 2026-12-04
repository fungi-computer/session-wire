import { createSessionClient } from "@fungi.computer/session-wire";
/** Open a transport client; the host supplies its authenticated fetch. */
export function connect(baseUrl: string, fetch: typeof globalThis.fetch) {
  return createSessionClient({ baseUrl, fetch });
}
