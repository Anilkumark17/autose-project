# shared

<!-- gk:section purpose owner=user hash=1b7e87ab5cd5 -->
## Purpose

Provides common infrastructure for the shop API, including central configuration, MongoDB connection handling, authentication middleware, error handling utilities, shared logger setup, and a Redis client for caching.
<!-- gk:end purpose -->

<!-- gk:section c4-component owner=gk hash=326d6a64305b -->
## Component diagram

```mermaid
flowchart LR
  subgraph g0["config"]
    f0["package.json"]
    f1["db.js"]
    f2["index.js"]
  end
  subgraph g1["middleware"]
    f3["auth.middleware.js"]
    f4["error.middleware.js"]
  end
  subgraph g2["util"]
    f5["errors.js"]
    f6["logger.js"]
    f7["redis.js"]
  end
  s0["auth-module<br/>[Subsystem]"]
  s1["payment-gateway<br/>[Subsystem]"]
  f1 --> f2
  f1 --> f6
  f3 --> f2
  f3 --> f5
  f3 --> s0
  f4 --> f5
  f4 --> f6
  f5 --> s1
  f6 --> f2
  f7 --> f2
  f7 --> f6
  linkStyle 4,7 stroke:red,stroke-width:2px
```
<!-- gk:end c4-component -->

<!-- gk:section components owner=gk hash=4d4860f3432f -->
## Components

| file | role | purpose |
| --- | --- | --- |
| `package.json` | config | Defines project metadata, scripts, and dependencies for the shop API. |
| `src/config/db.js` | config | Manages MongoDB connection and readiness checks. |
| `src/config/index.js` | config | Central configuration for environment, ports, JWT, Mongo, Redis, Stripe, OpenAI, mail, and paths. |
| `src/middleware/auth.middleware.js` | middleware | Provides authentication and role-based access control using JWT. |
| `src/middleware/error.middleware.js` | middleware | Handles 404 and error responses with logging. |
| `src/shared/errors.js` | util | Defines custom error classes and enriches payment errors with context from the payment service. |
| `src/shared/logger.js` | util | Configures a Winston logger with environment‑aware log levels and JSON formatting. |
| `src/shared/redis.js` | util | Manages a shared Redis client for caching operations, with error handling and connection management. |
<!-- gk:end components -->

<!-- gk:section dependencies owner=gk hash=956858461e8d -->
## Dependencies

- **Allowed:** none
- **Actual:** auth-module, payment-gateway

| from | to | imported file | status |
| --- | --- | --- | --- |
| [src/middleware/auth.middleware.js:6](../../../src/middleware/auth.middleware.js#L6) | auth-module | `src/modules/auth/auth.service.js` | not allowed |
| [src/shared/errors.js:4](../../../src/shared/errors.js#L4) | payment-gateway | `src/modules/payment/payment.service.js` | not allowed |
<!-- gk:end dependencies -->

<!-- gk:section nfrs owner=user hash=3410b12fa240 -->
## Quality requirements

- **modularity**: The shared subsystem shall consist of no more than 10 source files, each dedicated to a single role (config, middleware, or util) as defined in its path.
- **changeability**: All configuration changes shall be confined to files under src/config/ and must not require any modifications to files outside that directory.
- **analysability**: Every exported function or class in the shared subsystem must have a JSDoc comment, enabling generation of complete API documentation.
- **testability**: Each file in src/middleware and src/shared must achieve at least 80 % statement coverage in unit tests, measured by the project's coverage report.
<!-- gk:end nfrs -->

<!-- gk:section decisions owner=user hash=afa7a6c070f6 -->
## Decisions

### ADR-001: Layered organization of shared infrastructure

- **Status:** proposed
- **Context:** The shared subsystem includes configuration modules, authentication and error middleware, and utility services such as logger, Redis client, and error definitions.
- **Decision:** Implement a three‑layer pattern: config layer (src/config) provides settings, middleware layer (src/middleware) depends on config, and util layer (src/shared) depends on config but not on middleware, ensuring unidirectional dependencies.
<!-- gk:end decisions -->

<!-- gk:section backlog owner=gk hash=b1039d4f06ff -->
## Backlog

- [ ] **HIGH** R1: shared → auth-module at [src/middleware/auth.middleware.js:6](../../../src/middleware/auth.middleware.js#L6). Fix: Change src/middleware/auth.middleware.js to import auth via a shared interface instead of directly referencing src/modules/auth/auth.service.js
- [ ] **HIGH** R1: shared → payment-gateway at [src/shared/errors.js:4](../../../src/shared/errors.js#L4). Fix: Update src/shared/errors.js to remove the direct import of src/modules/payment/payment.service.js and use a shared error contract
<!-- gk:end backlog -->
