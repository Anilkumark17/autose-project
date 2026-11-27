# Application entry

<!-- gk:section purpose owner=user hash=a05ed5f409fc -->
## Purpose

Initializes the Express application, configures routes, middleware, and logging; boots the server by connecting to the database, creating the HTTP server, attaching the WebSocket chat layer, and starting to listen for requests.
<!-- gk:end purpose -->

<!-- gk:section c4-component owner=gk hash=fced2c31572f -->
## Component diagram

```mermaid
flowchart LR
  subgraph g0["controller"]
    f0["app.js"]
  end
  subgraph g1["other"]
    f1["server.js"]
  end
  s0["auth-module<br/>[Subsystem]"]
  s1["chat-service<br/>[Subsystem]"]
  s2["orders-management<br/>[Subsystem]"]
  s3["payment-gateway<br/>[Subsystem]"]
  s4["shared<br/>[Subsystem]"]
  f0 --> s0
  f0 --> s2
  f0 --> s3
  f0 --> s4
  f1 --> f0
  f1 --> s1
  f1 --> s4
```
<!-- gk:end c4-component -->

<!-- gk:section components owner=gk hash=0c4c85041ec5 -->
## Components

| file | role | purpose |
| --- | --- | --- |
| `src/app.js` | controller | Sets up Express app with routes, middleware, and logging. |
| `src/server.js` | other | Bootstraps the application by connecting the database, creating the HTTP server, attaching WebSocket chat, and starting listening. |
<!-- gk:end components -->

<!-- gk:section dependencies owner=gk hash=4ce432b09dca -->
## Dependencies

- **Allowed:** auth-module, chat-service, notify-email, orders-management, payment-gateway, shared
- **Actual:** auth-module, chat-service, orders-management, payment-gateway, shared

| from | to | imported file | status |
| --- | --- | --- | --- |
| [src/app.js:4](../../../src/app.js#L4) | auth-module | `src/modules/auth/auth.routes.js` | ok |
| [src/app.js:5](../../../src/app.js#L5) | payment-gateway | `src/modules/payment/payment.routes.js` | ok |
| [src/app.js:6](../../../src/app.js#L6) | orders-management | `src/modules/orders/order.routes.js` | ok |
| [src/app.js:7](../../../src/app.js#L7) | shared | `src/middleware/error.middleware.js` | ok |
| [src/app.js:8](../../../src/app.js#L8) | shared | `src/shared/logger.js` | ok |
| [src/server.js:5](../../../src/server.js#L5) | shared | `src/config/index.js` | ok |
| [src/server.js:6](../../../src/server.js#L6) | shared | `src/config/db.js` | ok |
| [src/server.js:7](../../../src/server.js#L7) | chat-service | `src/modules/chat/chat.socket.js` | ok |
| [src/server.js:8](../../../src/server.js#L8) | shared | `src/shared/logger.js` | ok |
<!-- gk:end dependencies -->

<!-- gk:section nfrs owner=user hash=b7cad84e79b6 -->
## Quality requirements

- **modularity**: src/app.js must import no more than 5 route modules (auth, payment, orders, etc.) to keep the controller layer modular.
- **changeability**: Introducing a new API route shall require changes only in src/app.js (adding the route import) and must not modify src/server.js.
- **analysability**: Every exported function in src/app.js and src/server.js must have JSDoc comments to enable static analysis tools.
- **testability**: src/server.js must expose a startServer(config) function that returns the HTTP server instance, allowing unit tests to verify server initialization without network I/O.
<!-- gk:end nfrs -->

<!-- gk:section decisions owner=user hash=f694bda09eab -->
## Decisions

### ADR-001: Two‑Layer Architecture: Controller and Bootstrap

- **Status:** proposed
- **Context:** src/app.js configures Express routes, middleware, and logging (presentation layer); src/server.js handles DB connection, HTTP server creation, WebSocket attachment, and listening (infrastructure layer).
- **Decision:** Separate concerns by placing request handling in src/app.js and all environment bootstrapping in src/server.js, establishing a clear controller‑infrastructure layering.
<!-- gk:end decisions -->

<!-- gk:section backlog owner=gk hash=1788f993b477 -->
## Backlog

No flagged dependencies.
<!-- gk:end backlog -->
