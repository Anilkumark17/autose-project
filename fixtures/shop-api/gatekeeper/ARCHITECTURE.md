# shop-api architecture

<!-- gk:section summary owner=gk hash=e6a44a2b7fd8 -->
## Summary

The shop‑API starts with the **Application entry** subsystem, which bootstraps an Express server, wires routes, middleware and logging, connects to MongoDB, creates the HTTP server, attaches the Socket.IO chat layer and begins listening for requests. Authentication is handled by the **auth** module, providing registration, login, token issuance and profile retrieval via routes, a controller, service logic and a Mongoose user model with password hashing. Real‑time chat is managed by the **chat** service, storing messages, validating users and integrating OpenAI to generate assistant replies through Socket.IO and its service layer. Transactional emails are sent by the **notify** subsystem using Nodemailer for welcomes, receipts and payment‑failure alerts. Order lifecycle is covered by the **orders** module, defining a MongoDB schema, exposing controller‑driven HTTP endpoints and implementing logic for creating, listing, retrieving and submitting orders for payment. Payment functionality resides in the **payment** subsystem, creating and managing Stripe payment intents, capturing and refunding payments, processing coupons, persisting records in MongoDB, exposing routes and handling Stripe webhook events. Common infrastructure—including configuration, MongoDB connection, authentication middleware, error handling, logger setup and a Redis client for caching—is provided by the **shared** package.
<!-- gk:end summary -->

<!-- gk:section c4-context owner=gk hash=4304c3f49e4e -->
## System context

```mermaid
flowchart LR
  user(["User<br/>[Person]"])
  system["shop-api<br/>[Software System]"]
  e0[("MongoDB<br/>[External Data Store]")]
  e1["Email service (Nodemailer)<br/>[External System]"]
  e2["OpenAI<br/>[External System]"]
  e3[("Redis<br/>[External Data Store]")]
  e4["Stripe<br/>[External System]"]
  user --> system
  system --> e0
  system --> e1
  system --> e2
  system --> e3
  system --> e4
```
<!-- gk:end c4-context -->

<!-- gk:section c4-containers owner=gk hash=aa1d733c6335 -->
## Containers

```mermaid
flowchart LR
  subgraph system["shop-api"]
    c0["Express API<br/>[Container]"]
  end
  e0[("MongoDB<br/>[Data Store]")]
  e1["Email service (Nodemailer)<br/>[External Service]"]
  e2["OpenAI<br/>[External Service]"]
  e3[("Redis<br/>[Data Store]")]
  e4["Stripe<br/>[External Service]"]
  c0 --> e0
  c0 --> e1
  c0 --> e2
  c0 --> e3
  c0 --> e4
```
<!-- gk:end c4-containers -->

<!-- gk:section subsystem-map owner=user hash=90a4cf53c2b4 -->
## Subsystem map

Edit names, purposes or globs here. GateKeeper reads them back and never overwrites this table.

| id | name | purpose | globs | doc |
| --- | --- | --- | --- | --- |
| app | Application entry | Initializes the Express application, configures routes, middleware, and logging; boots the server by connecting to the database, creating the HTTP server, attaching the WebSocket chat layer, and starting to listen for requests. | `src/app.js`, `src/server.js` | [README](systems/app/README.md) |
| auth-module | auth | Manages user authentication, providing registration, login, token issuance, and profile retrieval. Includes routes, controller, service logic, and a Mongoose user model with password hashing. | `src/modules/auth/**` | [README](systems/auth-module/README.md) |
| chat-service | chat | Manages real‑time chat threads, handling message storage, user authentication, and integration with OpenAI to generate assistant replies via Socket.IO and service layers. | `src/modules/chat/**` | [README](systems/chat-service/README.md) |
| notify-email | notify | Handles sending transactional emails (e.g., welcomes, receipts, payment failures) using Nodemailer, providing a centralized email service for the application. | `src/modules/notify/**` | [README](systems/notify-email/README.md) |
| orders-management | orders | Manages order lifecycle: defines MongoDB schema, handles HTTP requests via controller, registers Express routes, and implements business logic for creating, listing, retrieving, and submitting orders for payment. | `src/modules/orders/**` | [README](systems/orders-management/README.md) |
| payment-gateway | payment | Handles all payment-related functionality, including creating and managing Stripe payment intents, capturing and refunding payments, processing coupons, storing payment records in MongoDB, exposing Express routes, and handling Stripe webhook events. | `src/modules/payment/**` | [README](systems/payment-gateway/README.md) |
| shared | shared | Provides common infrastructure for the shop API, including central configuration, MongoDB connection handling, authentication middleware, error handling utilities, shared logger setup, and a Redis client for caching. | `package.json`, `src/config/**`, `src/middleware/**`, `src/shared/**` | [README](systems/shared/README.md) |
<!-- gk:end subsystem-map -->

<!-- gk:section dependency-rules owner=user hash=6ddc61eb2f0c -->
## Dependency rules

A row may depend on the columns marked `yes`. These are proposals: edit a cell to `yes` or `-`.

| from / to | app | auth-module | chat-service | notify-email | orders-management | payment-gateway | shared |
| --- | --- | --- | --- | --- | --- | --- | --- |
| app | . | yes | yes | yes | yes | yes | yes |
| auth-module | - | . | - | yes | - | - | yes |
| chat-service | - | - | . | - | - | - | yes |
| notify-email | - | - | - | . | - | - | yes |
| orders-management | - | - | - | - | . | yes | yes |
| payment-gateway | - | - | - | yes | - | . | yes |
| shared | - | - | - | - | - | - | . |

- **R1:** shared and config depend on no feature subsystem.
- **R2:** no cycles between subsystems; for a 2-cycle keep the direction that matches the call flow.
- **R3:** a feature may depend on another feature only through that feature's service or client files.
- **R4:** app may depend on everything.

R3 applies to each imported file, so marking a pair `yes` does not lift it.
<!-- gk:end dependency-rules -->

<!-- gk:section flagged owner=gk hash=931722637272 -->
## Flagged dependencies

| from | to | rule | reason | evidence |
| --- | --- | --- | --- | --- |
| shared | auth-module | R1 | shared must not depend on a feature subsystem | [src/middleware/auth.middleware.js:6](../src/middleware/auth.middleware.js#L6) |
| shared | payment-gateway | R1 | shared must not depend on a feature subsystem | [src/shared/errors.js:4](../src/shared/errors.js#L4) |
| payment-gateway | orders-management | R2 | removed to break cycle between orders-management and payment-gateway | [src/modules/payment/payment.service.js:5](../src/modules/payment/payment.service.js#L5) |
| chat-service | auth-module | R3 | feature depends on another feature outside of service/client files | [src/modules/chat/chat.service.js:4](../src/modules/chat/chat.service.js#L4) |
| orders-management | payment-gateway | R3 | feature depends on another feature outside of service/client files | [src/modules/orders/order.controller.js:5](../src/modules/orders/order.controller.js#L5) |
<!-- gk:end flagged -->
