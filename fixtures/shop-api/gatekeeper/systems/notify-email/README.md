# notify

<!-- gk:section purpose owner=user hash=8262e1aaf363 -->
## Purpose

Handles sending transactional emails (e.g., welcomes, receipts, payment failures) using Nodemailer, providing a centralized email service for the application.
<!-- gk:end purpose -->

<!-- gk:section c4-component owner=gk hash=4d8fa8517bda -->
## Component diagram

```mermaid
flowchart LR
  subgraph g0["service"]
    f0["email.service.js"]
  end
  s0["shared<br/>[Subsystem]"]
  f0 --> s0
```
<!-- gk:end c4-component -->

<!-- gk:section components owner=gk hash=9c7c70c41d8a -->
## Components

| file | role | purpose |
| --- | --- | --- |
| `src/modules/notify/email.service.js` | service | Sends transactional emails such as welcomes, receipts, and payment failures via Nodemailer. |
<!-- gk:end components -->

<!-- gk:section dependencies owner=gk hash=a4b22bd85090 -->
## Dependencies

- **Allowed:** shared
- **Actual:** shared

| from | to | imported file | status |
| --- | --- | --- | --- |
| [src/modules/notify/email.service.js:4](../../../src/modules/notify/email.service.js#L4) | shared | `src/config/index.js` | ok |
| [src/modules/notify/email.service.js:5](../../../src/modules/notify/email.service.js#L5) | shared | `src/shared/logger.js` | ok |
<!-- gk:end dependencies -->

<!-- gk:section nfrs owner=user hash=38a1a36e7993 -->
## Quality requirements

- **modularity**: The email service module must depend on no more than two external modules (src/config and src/shared/logger) to keep its own files isolated.
- **changeability**: Adding a new transactional email type shall require changes only in src/modules/notify/email.service.js and no other files.
- **analysability**: All exported functions in src/modules/notify/email.service.js must have JSDoc comments, enabling static analysis to identify 100% of its public API.
- **testability**: Each email‑sending function must be unit‑testable with a mocked Nodemailer transport, achieving at least 90% code‑coverage of email.service.js.
<!-- gk:end nfrs -->

<!-- gk:section decisions owner=user hash=e5ad788c31c8 -->
## Decisions

### ADR-001: Layered architecture for email notification subsystem

- **Status:** proposed
- **Context:** email.service.js implements the business logic for sending emails and imports configuration and logger utilities, forming a clear separation of concerns.
- **Decision:** Adopt a three‑layer pattern: a configuration layer (src/config), a service layer (src/modules/notify/email.service.js), and a cross‑cutting utilities layer (src/shared/logger), with dependencies directed inward only.
<!-- gk:end decisions -->

<!-- gk:section backlog owner=gk hash=1788f993b477 -->
## Backlog

No flagged dependencies.
<!-- gk:end backlog -->
