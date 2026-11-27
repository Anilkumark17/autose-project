# payment

<!-- gk:section purpose owner=user hash=57ded28a0a1d -->
## Purpose

Handles all payment-related functionality, including creating and managing Stripe payment intents, capturing and refunding payments, processing coupons, storing payment records in MongoDB, exposing Express routes, and handling Stripe webhook events.
<!-- gk:end purpose -->

<!-- gk:section c4-component owner=gk hash=64fc8ae2cad7 -->
## Component diagram

```mermaid
flowchart LR
  subgraph g0["client"]
    f4["stripe.client.js"]
  end
  subgraph g1["controller"]
    f0["payment.controller.js"]
    f5["webhook.controller.js"]
  end
  subgraph g2["model"]
    f1["payment.model.js"]
  end
  subgraph g3["route"]
    f2["payment.routes.js"]
  end
  subgraph g4["service"]
    f3["payment.service.js"]
  end
  s0["notify-email<br/>[Subsystem]"]
  s1["orders-management<br/>[Subsystem]"]
  s2["shared<br/>[Subsystem]"]
  f0 --> f3
  f2 --> f0
  f2 --> f5
  f2 --> s2
  f3 --> f1
  f3 --> f4
  f3 --> s0
  f3 --> s1
  f3 --> s2
  f4 --> s2
  f5 --> f3
  f5 --> f4
  f5 --> s2
  linkStyle 7 stroke:red,stroke-width:2px
```
<!-- gk:end c4-component -->

<!-- gk:section components owner=gk hash=382b4a812edd -->
## Components

| file | role | purpose |
| --- | --- | --- |
| `src/modules/payment/payment.controller.js` | controller | Manages payment intents, captures, refunds, and listing for authenticated users. |
| `src/modules/payment/payment.model.js` | model | Defines the Mongoose schema and model for payment records, including user, order, amount, status, and Stripe identifiers. |
| `src/modules/payment/payment.routes.js` | route | Sets up Express routes for payment operations such as listing, creating intents, capturing, refunding, and handling Stripe webhooks. |
| `src/modules/payment/payment.service.js` | service | Implements business logic for payments, including coupon handling, Stripe interactions, and caching coupon usage. |
| `src/modules/payment/stripe.client.js` | client | Provides a wrapper around the Stripe SDK for creating intents, capturing, refunding, and webhook event construction. |
| `src/modules/payment/webhook.controller.js` | controller | Handles incoming Stripe webhook events, delegating processing to the payment service and logging outcomes. |
<!-- gk:end components -->

<!-- gk:section dependencies owner=gk hash=ec98063db286 -->
## Dependencies

- **Allowed:** notify-email, shared
- **Actual:** notify-email, orders-management, shared

| from | to | imported file | status |
| --- | --- | --- | --- |
| [src/modules/payment/payment.routes.js:6](../../../src/modules/payment/payment.routes.js#L6) | shared | `src/middleware/auth.middleware.js` | ok |
| [src/modules/payment/payment.service.js:5](../../../src/modules/payment/payment.service.js#L5) | orders-management | `src/modules/orders/order.service.js` | not allowed |
| [src/modules/payment/payment.service.js:12](../../../src/modules/payment/payment.service.js#L12) | shared | `src/shared/errors.js` | ok |
| [src/modules/payment/payment.service.js:13](../../../src/modules/payment/payment.service.js#L13) | shared | `src/shared/logger.js` | ok |
| [src/modules/payment/payment.service.js:14](../../../src/modules/payment/payment.service.js#L14) | notify-email | `src/modules/notify/email.service.js` | ok |
| [src/modules/payment/payment.service.js:15](../../../src/modules/payment/payment.service.js#L15) | shared | `src/shared/redis.js` | ok |
| [src/modules/payment/stripe.client.js:4](../../../src/modules/payment/stripe.client.js#L4) | shared | `src/config/index.js` | ok |
| [src/modules/payment/stripe.client.js:5](../../../src/modules/payment/stripe.client.js#L5) | shared | `src/shared/logger.js` | ok |
| [src/modules/payment/webhook.controller.js:5](../../../src/modules/payment/webhook.controller.js#L5) | shared | `src/shared/logger.js` | ok |
<!-- gk:end dependencies -->

<!-- gk:section nfrs owner=user hash=ad969c14e39c -->
## Quality requirements

- **modularity**: The payment subsystem must consist of exactly six files: one controller, one webhook controller, one service, one client, one model, and one routes file, each dedicated to a single role.
- **changeability**: Any change to Stripe integration must be confined to the stripe.client.js file, with no other payment subsystem file requiring modification.
- **analysability**: All payment business logic must be implemented in payment.service.js, so that scanning that file reveals 100% of the subsystem's decision rules.
- **testability**: Each controller file (payment.controller.js and webhook.controller.js) must be unit‑testable with at least 90% statement coverage using mocks for payment.service.js.
<!-- gk:end nfrs -->

<!-- gk:section decisions owner=user hash=5a13252b85b6 -->
## Decisions

### ADR-001: Layered architecture for payment subsystem

- **Status:** proposed
- **Context:** The payment subsystem contains controllers, a service, a client wrapper, a model, and route definitions, each with distinct responsibilities and imports.
- **Decision:** Adopt a layered pattern where controllers handle HTTP, routes map URLs to controllers, the service encapsulates business logic, the client abstracts Stripe SDK calls, and the model defines persistence, ensuring separation of concerns.
<!-- gk:end decisions -->

<!-- gk:section backlog owner=gk hash=48d324221a09 -->
## Backlog

- [ ] **HIGH** R1: shared → payment-gateway at [src/shared/errors.js:4](../../../src/shared/errors.js#L4). Fix: Update src/shared/errors.js to remove the direct import of src/modules/payment/payment.service.js and use a shared error contract
- [ ] **HIGH** R2: payment-gateway → orders-management at [src/modules/payment/payment.service.js:5](../../../src/modules/payment/payment.service.js#L5). Fix: Refactor src/modules/payment/payment.service.js to depend on an abstraction in src/shared rather than directly on src/modules/orders/order.service.js
- [ ] **MEDIUM** R3: orders-management → payment-gateway at [src/modules/orders/order.controller.js:5](../../../src/modules/orders/order.controller.js#L5). Fix: Modify src/modules/orders/order.controller.js to use the payment gateway client API rather than importing src/modules/payment/payment.model.js
<!-- gk:end backlog -->
