# orders

<!-- gk:section purpose owner=user hash=fcf187206d89 -->
## Purpose

Manages order lifecycle: defines MongoDB schema, handles HTTP requests via controller, registers Express routes, and implements business logic for creating, listing, retrieving, and submitting orders for payment.
<!-- gk:end purpose -->

<!-- gk:section c4-component owner=gk hash=ec423326752f -->
## Component diagram

```mermaid
flowchart LR
  subgraph g0["controller"]
    f0["order.controller.js"]
  end
  subgraph g1["model"]
    f1["order.model.js"]
  end
  subgraph g2["route"]
    f2["order.routes.js"]
  end
  subgraph g3["service"]
    f3["order.service.js"]
  end
  s0["payment-gateway<br/>[Subsystem]"]
  s1["shared<br/>[Subsystem]"]
  f0 --> f3
  f0 --> s0
  f2 --> f0
  f2 --> s1
  f3 --> f1
  f3 --> s0
  f3 --> s1
  linkStyle 1 stroke:red,stroke-width:2px
```
<!-- gk:end c4-component -->

<!-- gk:section components owner=gk hash=318521457c93 -->
## Components

| file | role | purpose |
| --- | --- | --- |
| `src/modules/orders/order.controller.js` | controller | Handles HTTP requests for order creation, retrieval, submission, listing, and payment status. |
| `src/modules/orders/order.model.js` | model | Defines the MongoDB schema for orders, items, and related financial fields. |
| `src/modules/orders/order.routes.js` | route | Registers Express routes for order endpoints with authentication middleware. |
| `src/modules/orders/order.service.js` | service | Implements business logic for creating, listing, retrieving, and submitting orders for payment. |
<!-- gk:end components -->

<!-- gk:section dependencies owner=gk hash=97720c44fbd9 -->
## Dependencies

- **Allowed:** payment-gateway, shared
- **Actual:** payment-gateway, shared

| from | to | imported file | status |
| --- | --- | --- | --- |
| [src/modules/orders/order.controller.js:5](../../../src/modules/orders/order.controller.js#L5) | payment-gateway | `src/modules/payment/payment.model.js` | not allowed |
| [src/modules/orders/order.routes.js:5](../../../src/modules/orders/order.routes.js#L5) | shared | `src/middleware/auth.middleware.js` | ok |
| [src/modules/orders/order.service.js:4](../../../src/modules/orders/order.service.js#L4) | payment-gateway | `src/modules/payment/payment.service.js` | ok |
| [src/modules/orders/order.service.js:6](../../../src/modules/orders/order.service.js#L6) | shared | `src/shared/errors.js` | ok |
| [src/modules/orders/order.service.js:7](../../../src/modules/orders/order.service.js#L7) | shared | `src/shared/logger.js` | ok |
<!-- gk:end dependencies -->

<!-- gk:section nfrs owner=user hash=75b8d5b06fcf -->
## Quality requirements

- **modularity**: The orders subsystem shall be composed of exactly four files—order.model.js, order.service.js, order.controller.js, and order.routes.js—each implementing a single architectural concern.
- **changeability**: Any modification to order processing rules must be performed only in order.service.js, affecting at most one file in the subsystem.
- **analysability**: All external dependencies of the orders subsystem shall be discoverable by parsing the import statements in its four files, with no hidden runtime imports.
- **testability**: Each exported function in order.controller.js and order.service.js shall have unit tests achieving at least 80% line coverage for those files.
<!-- gk:end nfrs -->

<!-- gk:section decisions owner=user hash=59c2300a2807 -->
## Decisions

### ADR-001: Layered architecture for orders subsystem

- **Status:** proposed
- **Context:** The subsystem contains a model (data), a service (business logic), a controller (HTTP handling), and routes (Express endpoint registration) with imports only to lower layers or shared utilities.
- **Decision:** Enforce a four‑layer pattern where the model is the lowest layer, the service depends on the model, the controller depends on the service, and the routes depend on the controller, preventing upward dependencies.
<!-- gk:end decisions -->

<!-- gk:section backlog owner=gk hash=33b964fe5d87 -->
## Backlog

- [ ] **HIGH** R2: payment-gateway → orders-management at [src/modules/payment/payment.service.js:5](../../../src/modules/payment/payment.service.js#L5). Fix: Refactor src/modules/payment/payment.service.js to depend on an abstraction in src/shared rather than directly on src/modules/orders/order.service.js
- [ ] **MEDIUM** R3: orders-management → payment-gateway at [src/modules/orders/order.controller.js:5](../../../src/modules/orders/order.controller.js#L5). Fix: Modify src/modules/orders/order.controller.js to use the payment gateway client API rather than importing src/modules/payment/payment.model.js
<!-- gk:end backlog -->
