# Session wire

Engine-neutral Session contracts, maintained decoders, HTTP/SSE routes and a
remote client. Engines own persistence and execution; this package owns the
contract clients use to address them.

## Quickstart

Point the client at a host that already serves the Session HTTP contract.

```ts
import { createSessionClient } from "@fungi.computer/session-wire";

const agent = createSessionClient({ baseUrl: "https://agent.example" });
try {
  const capabilities = await agent.capabilities();
  const page = await agent.listSessions();
  console.log(capabilities, page.sessions);
} finally {
  await agent.close();
}
```

Supply `fetch` for host-owned authentication or an internal binding. A runtime
without a global `EventSource` can supply `eventSource` for live subscriptions.
The client never owns credentials, storage or an engine's lifetime beyond its
own transport resources.

## Examples

Read a bounded snapshot using a Session ID returned by that host's
`listSessions()`. Addressing a Session does not create it or perform I/O;
`read()` fetches the snapshot.

```ts
import { createSessionClient } from "@fungi.computer/session-wire";

const agent = createSessionClient({ baseUrl: "https://agent.example" });
try {
  const snapshot = await agent.session("existing-session").read({ limit: 20 });
  console.log({
    sessionId: snapshot.sessionId,
    messageCount: snapshot.messages.length,
    hasMore: snapshot.hasMore,
  });
} finally {
  await agent.close();
}
```

## Serve an engine

Implement `SessionAgent` and `Session`. Bind `createSessionHttpRoutes` from
`@fungi.computer/session-wire/http` to the host's session resolver, listing,
creation, deletion, extension controls and capabilities. The host admits each
request and attaches trusted metadata; request bodies cannot impersonate it. The
routes retain bounded history reads, strict-after replay cursors and race-safe
baseline-plus-live watches.

`GET /capabilities` returns the deployed engine's support for Session deletion,
branching, forking, titles, model preferences and extensions. An engine reports
its actual support; the transport does not infer support from a package name.
Shiitake supports all six operations. Feature-specific UI gating belongs to the
client application.

## Messages and compaction

Messages use Pi's provider-native `Message` types directly. Application display
payloads remain separate from model-facing tool results. The wire decoders
preserve provider metadata and the existing failure representation. The wire’s
message union retains Botanical’s optional `modelFailure` and `providerError`
fields on assistant messages, so extracting the transport does not erase the
cause shown for a failed turn.

Compaction token counts can be unknown: `tokensBefore` and `tokensAfter` are
nullable. A consumer must not turn an unknown count into zero. System messages
belong to model context and need not be rendered as conversation text.

## Package boundaries

The root exports the client-facing contract and remote client. `/http` serves
that contract. `/effect` and `/effect-client` supply the Effect interface and
its Promise adapter. Shared schema modules let an engine use the same grammar
for durable entries and transport without importing another engine's storage.

This extraction does not select or publish an alternative engine. Package
publication remains part of the separately authorized release process.
