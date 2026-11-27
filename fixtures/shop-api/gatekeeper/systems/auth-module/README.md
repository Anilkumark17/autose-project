# auth

<!-- gk:section purpose owner=user hash=226d3437c3c5 -->
## Purpose

Manages user authentication, providing registration, login, token issuance, and profile retrieval. Includes routes, controller, service logic, and a Mongoose user model with password hashing.
<!-- gk:end purpose -->

<!-- gk:section c4-component owner=gk hash=5c4e36caff7e -->
## Component diagram

```mermaid
flowchart LR
  subgraph g0["controller"]
    f0["auth.controller.js"]
  end
  subgraph g1["model"]
    f3["user.model.js"]
  end
  subgraph g2["route"]
    f1["auth.routes.js"]
  end
  subgraph g3["service"]
    f2["auth.service.js"]
  end
  s0["notify-email<br/>[Subsystem]"]
  s1["shared<br/>[Subsystem]"]
  f0 --> f2
  f1 --> f0
  f1 --> s1
  f2 --> f3
  f2 --> s0
  f2 --> s1
```
<!-- gk:end c4-component -->

<!-- gk:section components owner=gk hash=d751c8ce76f1 -->
## Components

| file | role | purpose |
| --- | --- | --- |
| `src/modules/auth/auth.controller.js` | controller | Handles user registration, login, and profile retrieval endpoints. |
| `src/modules/auth/auth.routes.js` | route | Defines authentication routes and associates them with controller actions. |
| `src/modules/auth/auth.service.js` | service | Business logic for user registration, login, token signing, and user lookup. |
| `src/modules/auth/user.model.js` | model | Mongoose schema and model for user data with password hashing utilities. |
<!-- gk:end components -->

<!-- gk:section dependencies owner=gk hash=9efa55d516d8 -->
## Dependencies

- **Allowed:** notify-email, shared
- **Actual:** notify-email, shared

| from | to | imported file | status |
| --- | --- | --- | --- |
| [src/modules/auth/auth.routes.js:5](../../../src/modules/auth/auth.routes.js#L5) | shared | `src/middleware/auth.middleware.js` | ok |
| [src/modules/auth/auth.service.js:4](../../../src/modules/auth/auth.service.js#L4) | shared | `src/config/index.js` | ok |
| [src/modules/auth/auth.service.js:6](../../../src/modules/auth/auth.service.js#L6) | shared | `src/shared/errors.js` | ok |
| [src/modules/auth/auth.service.js:7](../../../src/modules/auth/auth.service.js#L7) | notify-email | `src/modules/notify/email.service.js` | ok |
<!-- gk:end dependencies -->

<!-- gk:section nfrs owner=user hash=81021efedde0 -->
## Quality requirements

- **modularity**: The auth module shall consist of exactly four files, each dedicated to a single role: controller, route, service, and model.
- **changeability**: Any change to authentication business rules must be made only in auth.service.js, with no required edits to auth.controller.js, auth.routes.js, or user.model.js.
- **analysability**: Static analysis must detect zero circular imports among the auth module files.
- **testability**: Unit tests shall achieve at least 80% line coverage for each of the four auth module files.
<!-- gk:end nfrs -->

<!-- gk:section decisions owner=user hash=f256dbae332f -->
## Decisions

### ADR-001: Layered architecture for auth module

- **Status:** proposed
- **Context:** The auth module contains a route file, a controller, a service, and a Mongoose model, each with a distinct responsibility.
- **Decision:** Implement a three‑layer pattern: routes invoke controller actions, controllers call service methods, and services interact with the model; each layer depends only on the layer directly below, preserving separation of concerns.
<!-- gk:end decisions -->

<!-- gk:section backlog owner=gk hash=f6443683cab9 -->
## Backlog

- [ ] **HIGH** R1: shared → auth-module at [src/middleware/auth.middleware.js:6](../../../src/middleware/auth.middleware.js#L6). Fix: Change src/middleware/auth.middleware.js to import auth via a shared interface instead of directly referencing src/modules/auth/auth.service.js
- [ ] **MEDIUM** R3: chat-service → auth-module at [src/modules/chat/chat.service.js:4](../../../src/modules/chat/chat.service.js#L4). Fix: Edit src/modules/chat/chat.service.js to call the auth module through its public client API instead of importing src/modules/auth/user.model.js
<!-- gk:end backlog -->
