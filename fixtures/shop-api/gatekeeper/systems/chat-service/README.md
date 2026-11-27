# chat

<!-- gk:section purpose owner=user hash=33da52a7c090 -->
## Purpose

Manages real‑time chat threads, handling message storage, user authentication, and integration with OpenAI to generate assistant replies via Socket.IO and service layers.
<!-- gk:end purpose -->

<!-- gk:section c4-component owner=gk hash=5d88616e138c -->
## Component diagram

```mermaid
flowchart LR
  subgraph g0["client"]
    f2["llm.client.js"]
  end
  subgraph g1["middleware"]
    f1["chat.socket.js"]
  end
  subgraph g2["model"]
    f3["message.model.js"]
  end
  subgraph g3["service"]
    f0["chat.service.js"]
  end
  s0["auth-module<br/>[Subsystem]"]
  s1["shared<br/>[Subsystem]"]
  f0 --> f2
  f0 --> f3
  f0 --> s0
  f0 --> s1
  f1 --> f0
  f1 --> s1
  f2 --> s1
  linkStyle 2 stroke:red,stroke-width:2px
```
<!-- gk:end c4-component -->

<!-- gk:section components owner=gk hash=0c1eef031998 -->
## Components

| file | role | purpose |
| --- | --- | --- |
| `src/modules/chat/chat.service.js` | service | Provides chat thread management and message handling, integrating user data and LLM responses. |
| `src/modules/chat/chat.socket.js` | middleware | Sets up Socket.IO for real‑time chat, authenticating users and routing chat events. |
| `src/modules/chat/llm.client.js` | client | Wraps OpenAI API calls to generate assistant replies for chat conversations. |
| `src/modules/chat/message.model.js` | model | Defines the MongoDB schema for storing chat messages with roles and content. |
<!-- gk:end components -->

<!-- gk:section dependencies owner=gk hash=749e26966d88 -->
## Dependencies

- **Allowed:** shared
- **Actual:** auth-module, shared

| from | to | imported file | status |
| --- | --- | --- | --- |
| [src/modules/chat/chat.service.js:4](../../../src/modules/chat/chat.service.js#L4) | auth-module | `src/modules/auth/user.model.js` | not allowed |
| [src/modules/chat/chat.service.js:7](../../../src/modules/chat/chat.service.js#L7) | shared | `src/shared/errors.js` | ok |
| [src/modules/chat/chat.service.js:8](../../../src/modules/chat/chat.service.js#L8) | shared | `src/shared/logger.js` | ok |
| [src/modules/chat/chat.socket.js:5](../../../src/modules/chat/chat.socket.js#L5) | shared | `src/config/index.js` | ok |
| [src/modules/chat/chat.socket.js:7](../../../src/modules/chat/chat.socket.js#L7) | shared | `src/shared/logger.js` | ok |
| [src/modules/chat/llm.client.js:4](../../../src/modules/chat/llm.client.js#L4) | shared | `src/config/index.js` | ok |
| [src/modules/chat/llm.client.js:5](../../../src/modules/chat/llm.client.js#L5) | shared | `src/shared/logger.js` | ok |
<!-- gk:end dependencies -->

<!-- gk:section nfrs owner=user hash=b100ade2be8c -->
## Quality requirements

- **modularity**: The chat subsystem must keep each concern in separate files: service, socket, client, and model, with no file importing more than two other subsystem files.
- **changeability**: Adding a new LLM provider must require changes in at most one file (llm.client.js) and no modifications to chat.service.js.
- **analysability**: Static analysis tools must be able to identify all external dependencies of the chat subsystem by scanning import statements in the four files, which must not exceed ten total imports.
- **testability**: Each of the four subsystem files must achieve at least 80% branch coverage in unit tests, and the socket layer must be mockable without starting a real Socket.IO server.
<!-- gk:end nfrs -->

<!-- gk:section decisions owner=user hash=af51883bf085 -->
## Decisions

### ADR-001: Layered architecture separating transport, service, client, and data layers

- **Status:** proposed
- **Context:** chat.socket.js handles real‑time transport, chat.service.js contains business logic, llm.client.js wraps external LLM calls, and message.model.js defines persistence. Imports flow from socket → service → client/model, never outward.
- **Decision:** Adopt a four‑layer pattern where dependencies flow inward: transport → service → client & data, preventing circular imports and isolating external APIs.
<!-- gk:end decisions -->

<!-- gk:section backlog owner=gk hash=b81746683bc7 -->
## Backlog

- [ ] **MEDIUM** R3: chat-service → auth-module at [src/modules/chat/chat.service.js:4](../../../src/modules/chat/chat.service.js#L4). Fix: Edit src/modules/chat/chat.service.js to call the auth module through its public client API instead of importing src/modules/auth/user.model.js
<!-- gk:end backlog -->
