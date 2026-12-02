# Plan: Opt-in SMTP Transport

**Status**: Done

## Summary

Add a first-class SMTP transport, `SmtpSender`, backed by the optional peer dependency `nodemailer@^10`, and expose it **only** through the new `ts-mailkit/smtp` subpath. The implementation lives in `src/transports/smtp/` like every other transport; the subpath is only the package export boundary, not a separate package or a different source layout. The root barrel (`src/index.ts`) must not export the SMTP module, so importing `ts-mailkit` never pulls in `nodemailer` or Node-only transport code. SMTP users opt in explicitly:

```ts
import { createMailKit } from "ts-mailkit";
import { SmtpSender } from "ts-mailkit/smtp";
```

The adapter implements `IEmailSender.send`, `sendBulk` (sequential, recipient-private copies), `verify()`, and `close()`. Provider-side template methods (`sendKnownTemplate`, `sendBulkKnownTemplate`) are intentionally omitted because SMTP has no template store; `MailKit` will throw its standard `ConfigurationError` if they are called.

This change also adds an optional `EmailAttachment.encoding` field (`"base64" | "utf8"`) to remove the current ambiguity in string attachment content. SMTP defaults string content to UTF-8; Cpaas keeps its existing base64 default for backward compatibility but honors an explicit `encoding: "utf8"`.

Target branch: `v3`; anticipated release: `3.3.0`.

## Scope

- **In-Scope**:
  - Optional `nodemailer@^10` peer dependency and `ts-mailkit/smtp` export condition (ESM + CJS).
  - Multi-entry build (`src/index.ts` + `src/transports/smtp/index.ts`) with `nodemailer` external.
  - `SmtpSender` configuration, message mapping, lazy nodemailer loading, error wrapping, `sendBulk`, `verify`, `close`.
  - `EmailAttachment.encoding` core type addition and Cpaas `"utf8"` support.
  - Unit tests with a mocked nodemailer module and an in-process SMTP integration test.
  - Packaging guard that proves the root bundle does not reference SMTP/nodemailer and that error class identity survives code splitting.
  - README, `AGENTS.md`, and `changelogs/v3.md` updates.
- **Out-of-Scope**:
  - In-house SMTP protocol/MIME implementation.
  - Cloudflare Workers (`workerd`) SMTP support; `nodemailer` requires Node TCP sockets. SMTP is Node 20+, Bun, and Deno-with-npm compatibility only.
  - Subpath exports for `cpaas`, `memory`, `console`, `core`, `templates`, or `renderers` (existing tree-shaking is sufficient).
  - Provider-side templates over SMTP, retries, queueing, rate limiting, or client-side concurrency beyond sequential bulk sends.
  - A nested SMTP-client contract or transporter injection API; custom clients implement `IEmailSender` directly.
  - DKIM key generation (only pass-through of nodemailer DKIM config).
  - Tracking (`trackClicks`, `trackOpens`), tags, metadata, and client-reference provider features (no SMTP equivalent; callers can use custom headers).

## Public API Design

### `ts-mailkit/smtp` exports

- `SmtpSender` (`readonly name = "smtp"`)
- `SmtpConfig`
- `SmtpAuth`, `SmtpOAuth2Auth`, `SmtpTlsOptions`, `SmtpDkimOptions`, `SmtpLogger`

Internal-only types (message shape, nodemailer transporter seam, parsed send info) stay private to `smtp-sender.ts` and are not exported from `ts-mailkit/smtp`. `IEmailSender` remains the only public extension boundary for custom transports.

Canonical source layout:

- `src/transports/smtp/types.ts` — public types and config.
- `src/transports/smtp/smtp-sender.ts` — `SmtpSender` implementation.
- `src/transports/smtp/index.ts` — public entry barrel (the only new re-export module; same role as `src/index.ts` for this subpath).

### `SmtpConfig`

```ts
interface SmtpConfig {
  from: Recipient; // required default sender
  host: string; // required SMTP host
  port?: number; // default: 465 when secure, else 587
  secure?: boolean; // default: port === 465
  auth?: SmtpAuth;
  tls?: SmtpTlsOptions;
  ignoreTLS?: boolean;
  requireTLS?: boolean;
  name?: string; // EHLO hostname
  localAddress?: string;
  connectionTimeout?: number;
  greetingTimeout?: number;
  socketTimeout?: number;
  dnsTimeout?: number;
  pool?: boolean;
  maxConnections?: number;
  maxMessages?: number;
  dkim?: SmtpDkimOptions | SmtpDkimOptions[];
  logger?: boolean | SmtpLogger;
  debug?: boolean;
}
```

Validation rules (throw `ConfigurationError`):

- `from` non-empty after `normalizeRecipient`.
- `host` must be a non-empty string.
- `port`, when set, is an integer in `1..65535`.
- Plain auth requires non-empty `user` and `pass`.
- OAuth2 auth requires `user`, `clientId`, `clientSecret`, and `refreshToken`.

### Internal message shape

`SmtpSender` builds a nodemailer-compatible message object privately:

- Normalized `from`, `to`, `cc`, `bcc`, and `replyTo` using the canonical `EmailAddress` type.
- `subject`, `html`, `text`, and custom `headers` passed through.
- Attachments mapped to `{ filename, content, contentType, cid, encoding? }`.
- An explicit `envelope` (`from`, `to`) calculated from the visible recipients and BCC list.

No nodemailer type appears in the published declarations. Custom SMTP clients should implement `IEmailSender` directly rather than depending on a nested transporter contract.

### Message mapping

| Core option                                                        | SMTP behavior                                                                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `from`                                                             | Normalized `From` header; also `envelope.from` unless `bounceAddress` (bulk) is set                                                              |
| `to`, `cc`, `bcc`                                                  | Normalized headers; all addresses combined into `envelope.to` so BCC delivery works                                                              |
| `replyTo`                                                          | Normalized `replyTo`                                                                                                                             |
| `subject`, `html`, `text`                                          | Passed through                                                                                                                                   |
| `headers`                                                          | Passed through                                                                                                                                   |
| `attachments`                                                      | `{ filename, content, contentType, cid, encoding? }`; content type falls back to `mimeType`, then `contentType`, then `application/octet-stream` |
| `bounceAddress` (bulk only)                                        | `envelope.from`; `From` header remains the visible sender                                                                                        |
| `tags`, `metadata`, `trackClicks`, `trackOpens`, `clientReference` | Ignored; documented as unsupported by SMTP                                                                                                       |

Attachment encoding rules:

- String + `encoding: "base64"` → nodemailer receives `encoding: "base64"`.
- String + `encoding: "utf8"` or omitted → passed as UTF-8 text (nodemailer default; no `encoding` option).
- `Uint8Array` → binary content; any `encoding` is ignored.

### `sendBulk`

- Normalize `options.to`; throw `TransportError` if the recipient list is empty.
- Send sequentially, one SMTP message per recipient:
  - `message.to` contains only that recipient.
  - `cc` and `bcc` are included only on the first message so they receive exactly one copy.
  - `envelope.to` contains only the recipients actually included in that message.
- Resolve the nodemailer transporter once and reuse it (important for `pool: true`).
- Failure stops the loop and throws `TransportError` with the recipient index, total count, and address, for example:
  `SmtpSender: Batch send failed for recipient 2 of 5 (user@example.com) - 550 5.1.1 User unknown`.
- Result: one recipient returns the single nodemailer info object; multiple recipients return `{ messageId, rawResponse: info[] }` where `rawResponse` is the nodemailer info objects in send order, matching the existing Cpaas `postMany` convention.

### Results and errors

- Success: `{ success: true, messageId: info.messageId, rawResponse: info }`.
- Errors: wrap in `TransportError` with:
  - `transportName: "smtp"`
  - `statusCode: err.responseCode`
  - `responseBody: err.response`
  - `rawResponse: err`
  - `cause: err`
- `verify()` calls nodemailer's `verify()` and resolves `true` or throws a wrapped `TransportError`.
- `close()` closes the internal nodemailer transporter; it is a no-op if no transporter has been created yet.

### Lazy nodemailer loading

- No top-level `import`/`require` of `nodemailer`; only `await import("nodemailer")` inside `createTransporter()` on the first `send`, `sendBulk`, or `verify`.
- Resolve both module shapes:
  `const createTransport = mod.createTransport ?? mod.default?.createTransport`.
- Cache the resolved transporter; clear a rejected load promise so a later call can retry.
- Missing peer error must be actionable, for example:
  `SmtpSender: The optional "nodemailer" package is required. Install it with "pnpm add nodemailer".`
- Tests use `vi.mock("nodemailer", ...)` to intercept `createTransport`; there is no public injection seam.

## Implementation Steps

### Phase 1: Dependency and shared type foundation

1. **Add nodemailer and manifest scaffolding**
   - _Details_: Run `pnpm add -D nodemailer@^10.6.2` (updates `package.json` and `pnpm-lock.yaml`). Add to `package.json`:
     - `peerDependencies: { "nodemailer": "^10.0.0" }`
     - `peerDependenciesMeta: { "nodemailer": { "optional": true } }`
     - `"smtp"` keyword.
     - Version `3.3.0`.
     - The `./smtp` export condition:
       ```json
       "./smtp": {
         "types": "./dist/transports/smtp/index.d.ts",
         "import": "./dist/smtp.js",
         "require": "./dist/smtp.cjs"
       }
       ```
   - _Dependencies_: None.
   - _Note_: If TypeScript cannot resolve nodemailer v10 types through its `exports` map, add `@types/nodemailer` as a dev dependency; do not export nodemailer types from the adapter.

2. **Add `EmailAttachment.encoding` and Cpaas UTF-8 support**
   - _Details_:
     - `src/core/types.ts`: add `encoding?: "base64" | "utf8"` with JSDoc stating it applies only to string `content` and defaults are transport-specific (Cpaas: `base64`, SMTP: `utf8`).
     - `src/transports/cpaas/cpaas-sender.ts`: in `toAttachmentPayload`, when `typeof content === "string"`:
       - `encoding === "utf8"` → base64-encode the UTF-8 bytes (`TextEncoder` + `Buffer` or `btoa` fallback).
       - `"base64"` or omitted → pass through unchanged (backward compatible).
       - `Uint8Array` → existing base64 behavior.
     - `test/unit/cpaas-sender.test.ts`: add coverage for explicit `utf8`, explicit `base64`, and omitted encoding.
   - _Dependencies_: None; parallel with Step 1.

### Phase 2: SMTP adapter

3. **Create SMTP types**
   - _Details_: Add `src/transports/smtp/types.ts` with the public config/auth/TLS/DKIM/logger types listed in “Public API Design”. Keep message/info/nodemailer-facing types private to `smtp-sender.ts`. Import core types type-only (`Recipient`, `EmailAddress`). Do not import nodemailer types.
   - _Dependencies_: Step 2 (for `EmailAttachment.encoding` references, if used in `SmtpAttachment`).

4. **Implement `SmtpSender`**
   - _Details_: Add `src/transports/smtp/smtp-sender.ts`:
     - `class SmtpSender implements IEmailSender` with `readonly name = "smtp"`.
     - Constructor validation and default port/secure resolution.
     - `send`, `sendBulk`, `verify`, `close`.
     - Internal `getTransporter`, `createTransporter`, `buildMessage`, `toSmtpAttachment`, `toTransportOptions`, `wrapError`.
     - Use `normalizeRecipient` / `normalizeRecipients` from `src/core/types.ts`.
     - Read `bounceAddress` through an internal `SendMailOptions & Partial<Pick<BulkSendOptions, "bounceAddress">>` type, since `SendMailOptions` does not include `TrackingOptions`.
     - Do **not** implement `sendKnownTemplate` or `sendBulkKnownTemplate`.
   - _Dependencies_: Steps 1 and 3.

5. **Create the public subpath entry**
   - _Details_: Add `src/transports/smtp/index.ts` that exports `SmtpSender` and the public types from the canonical modules. This is a public entry barrel, analogous to `src/index.ts`.
   - **Do not modify `src/index.ts`.** The root barrel must not re-export the SMTP module.
   - _Dependencies_: Step 4.

### Phase 3: Packaging and guardrails

6. **Configure the multi-entry build**
   - _Details_: In `vite.config.ts`, change:
     ```ts
     entry: {
       index: "src/index.ts",
       smtp: "src/transports/smtp/index.ts",
     }
     ```
     Keep `dts: false` (declarations remain `tsc --emitDeclarationOnly`). Add `deps: { neverBundle: ["nodemailer"] }` to guarantee nodemailer is never bundled. Confirm output is `dist/index.js|cjs` + `dist/smtp.js|cjs` and that shared core modules are emitted as shared chunks so class identity is preserved.
   - _Dependencies_: Step 5.

7. **Add a packaging guard**
   - _Details_: Add `scripts/check-packaging.mjs` and a `check:packaging` script. Extend `prepublishOnly` to run it after `build`.
     Assertions:
     - Every `exports` target in `package.json` exists.
     - `dist/index.js`, `dist/index.cjs`, and `dist/index.d.ts` contain neither `nodemailer` nor `SmtpSender`.
     - `dist/smtp.js` and `dist/smtp.cjs` reference `nodemailer`.
     - Both built SMTP entries export a function `SmtpSender`.
     - Constructing an invalid `SmtpSender` from `dist/smtp.js` and `dist/smtp.cjs` throws an error that is `instanceof` the `ConfigurationError` imported from the corresponding root entry (guards against duplicate class copies after code splitting).
   - _Dependencies_: Step 6.

### Phase 4: Tests

8. **Unit-test `SmtpSender` with a mocked nodemailer module**
   - _Details_: Add `test/unit/smtp-sender.test.ts`. Use `vi.mock("nodemailer", ...)` so `createTransport` returns a fake transporter that records messages, returns configurable info, or throws. Cover:
     - Constructor validation: missing `from`, missing/invalid `host`, invalid port, invalid auth.
     - Options forwarding to `createTransport`: port/secure defaults (465/true, 587/false), explicit overrides, `tls`, `pool`, timeouts, `dkim`, `logger`, `debug`, `name`.
     - Message mapping: recipient normalization, `from` override, cc/bcc/replyTo, headers, attachments (UTF-8, base64, `Uint8Array`, content-type fallback), envelope addresses.
     - `bounceAddress` mapping to `envelope.from` in bulk sends.
     - Result mapping and error wrapping (`responseCode`, `response`, `cause`, `transportName`).
     - `sendBulk`: sequential messages, one recipient per message, cc/bcc only first, envelope privacy, single-vs-array `rawResponse`, `messageId`, fail-fast index/address, empty recipient list.
     - `verify` success/failure; `close` delegation and no-op before first send.
     - Missing-peer error path by making the mocked dynamic import reject.
   - _Note_: If `vi.mock("nodemailer")` cannot intercept the dynamic import in this toolchain, extract the loader into an internal (non-exported) module and mock that module. Do not reintroduce a public injection seam.
   - _Dependencies_: Step 4.

9. **Integration-test real SMTP delivery**
   - _Details_: Add `test/unit/smtp-integration.test.ts` with a minimal in-process `node:net` SMTP server (no new dev dependency):
     - Random loopback port; handles `EHLO`, `AUTH PLAIN` (or `AUTH LOGIN`), `MAIL FROM`, `RCPT TO`, `DATA`, `QUIT`; captures envelope recipients and raw message data.
     - Send via `new SmtpSender({ host: "127.0.0.1", port, secure: false, ignoreTLS: true, auth: {...}, from })`; assert one message, expected `From`/`To`/`Subject`, body content, and attachment MIME part.
     - Close the server and sender in `finally`/`afterEach`.
   - _Dependencies_: Step 4; parallel with Step 8.
   - _Fallback_: If a local listener is unsuitable in CI, replace this with a mocked-`createTransport` + real nodemailer `streamTransport` MIME assertion and keep the option-forwarding test; note the limitation in the test file.

### Phase 5: Documentation and verification

10. **Update documentation**
    - _Details_:
      - `README.md`: add SMTP to Key Features; add an “SMTP (opt-in)” usage section with install (`pnpm add ts-mailkit nodemailer`), config example, TLS/OAuth2/DKIM/pool pointers, bulk semantics, attachment encoding example, and the compatibility note (Node 20+/Bun/Deno; not Cloudflare Workers). Explicitly state that `ts-mailkit` never includes SMTP/nodemailer and that `ts-mailkit/smtp` is the only entry.
      - Fix the existing attachments example by adding `encoding: "utf8"` to the plain-text attachment.
      - `AGENTS.md`: add `src/transports/smtp/` to Architectural Boundaries; document the subpath-only rule; correct the build description from `tsdown.config.ts` to `vite.config.ts` (`pack.dts = false`, multi-entry); update the zero-dependency wording to “core + HTTP transports are zero-dependency; SMTP uses optional nodemailer”; allow public entry barrels (`src/index.ts`, `src/transports/smtp/index.ts`).
      - `changelogs/v3.md`: add a `3.3.0` section with Added/Changed entries for SMTP, the subpath, `sendBulk`, `verify`/`close`, and `EmailAttachment.encoding`.
    - _Dependencies_: Steps 4–7.

11. **Run the full verification sequence**
    - _Details_: Execute the commands in the Verification Plan below, inspect the built output, and fix any failures.
    - _Dependencies_: All previous steps.

## Relevant Files & Symbols

- `src/core/types.ts`: add `EmailAttachment.encoding`; reuse `Recipient`, `EmailAddress`, `SendMailOptions`, `BulkSendOptions`, `SendResult`, `normalizeRecipient`, `normalizeRecipients`.
- `src/transports/sender.interface.ts`: reference contract for `SmtpSender`; no changes required.
- `src/transports/cpaas/cpaas-sender.ts`: update `toAttachmentPayload` for explicit `utf8` encoding and a shared base64 encoder.
- `src/transports/cpaas/types.ts`: reference for config/type organization.
- `src/transports/memory/memory-sender.ts`: reference for `IEmailSender` implementation style.
- `src/transports/smtp/types.ts`: new SMTP config/auth/TLS/DKIM/logger types; internal message types stay private.
- `src/transports/smtp/smtp-sender.ts`: new `SmtpSender`.
- `src/transports/smtp/index.ts`: new public subpath entry barrel.
- `src/index.ts`: must remain unchanged; SMTP is intentionally absent.
- `vite.config.ts`: multi-entry `pack.entry` and `pack.deps.neverBundle`.
- `package.json`: version, keyword, exports, peer dependency metadata, `check:packaging`, `prepublishOnly`.
- `pnpm-lock.yaml`: generated by the nodemailer install.
- `scripts/check-packaging.mjs`: new post-build isolation guard.
- `test/unit/smtp-sender.test.ts`: new unit tests.
- `test/unit/smtp-integration.test.ts`: new loopback SMTP integration test.
- `test/unit/cpaas-sender.test.ts`: attachment encoding coverage.
- `README.md`, `AGENTS.md`, `changelogs/v3.md`: documentation updates.

## Verification Plan

1. **Automated tests**:
   - `pnpm run check`
   - `pnpm run typecheck`
   - `pnpm run test:unit test/unit/smtp-sender.test.ts`
   - `pnpm run test:unit test/unit/smtp-integration.test.ts`
   - `pnpm run test:unit`
   - `pnpm run build`
   - `pnpm run check:packaging`

2. **Manual build-output checks**:
   - `grep -R "nodemailer" dist/index.js dist/index.cjs dist/index.d.ts` → no matches.
   - `grep -R "SmtpSender" dist/index.js dist/index.cjs dist/index.d.ts` → no matches.
   - `grep -R "nodemailer" dist/smtp.js dist/smtp.cjs` → at least one match in each.
   - Confirm `dist/transports/smtp/index.d.ts`, `dist/transports/smtp/smtp-sender.d.ts`, and `dist/transports/smtp/types.d.ts` exist.
   - ESM smoke: `node --input-type=module -e "import('./dist/smtp.js').then(m => console.log(typeof m.SmtpSender))"` → `function`.
   - CJS smoke: `node -e "const m = require('./dist/smtp.cjs'); console.log(typeof m.SmtpSender)"` → `function`.
   - Inspect `dist/smtp.js` and `dist/smtp.cjs` to confirm the nodemailer import remains dynamic/external and is not inlined.
   - Confirm `dist/index.js` does not import `dist/smtp.js`.

3. **Behavioral smoke (optional, requires a real SMTP account)**:
   - Configure `SmtpSender` with STARTTLS on port 587, send a raw email with an attachment, verify delivery and headers.
   - Repeat with `pool: true` and `verify()` before sending.
   - Confirm `sendBulkMail` delivers private copies to multiple recipients with cc/bcc only on the first message.

## Context & Decisions Log

- **2026-12-02**: User requested an SMTP provider/adapter that follows the library's pattern so consumers “only import what they need and the rest is not included in the built app.”
- **2026-12-02**: User selected: “Optional nodemailer peer dependency behind a ts-mailkit/smtp subpath (recommended: battle-tested TLS/MIME/DKIM/auth/pooling, core stays zero-dep, SMTP is Node/Bun/Deno only).”
- **2026-12-02**: User asked whether subpaths are needed for only-used transports and confirmed the existing structure is fine if not. Decision: no subpaths for existing transports; `sideEffects: false` + named exports handle tree-shaking. Only SMTP gets a subpath because it introduces an optional peer and Node-only code. Root barrel stays unchanged.
- **2026-12-02**: User selected: “Add optional encoding?: "base64" | "utf8" to EmailAttachment; SMTP defaults strings to UTF-8, Cpaas keeps base64 default but honors explicit utf8.”
- **2026-12-02**: User selected: “Sequential individual messages per recipient with recipient privacy; cc/bcc on the first message only; fail fast with recipient index.”
- **2026-12-02**: User selected: “^10.0.0 (current stable; bundled TypeScript types, ESM+CJS; SMTP requires Node 20+; core stays Node 18+).”
- **2026-12-02**: User rejected the nested `SmtpConfig.transporter` / `transporterFactory` escape hatch: overriders can implement `IEmailSender` directly. Decision: remove the nested contract/injection API; `IEmailSender` is the only public extension boundary. Tests mock the `nodemailer` module instead.

## Key Decisions & Trade-offs

- **`IEmailSender` is the only extension boundary**: Custom SMTP clients implement the existing transport interface directly; the SMTP adapter does not expose a nested `SmtpTransporter` contract or injection factory. This keeps the public API small and avoids a second abstraction that would duplicate `IEmailSender`.
- **Nodemailer over an in-house client**: Delivers correct MIME, TLS/STARTTLS, auth mechanisms, DKIM, and pooling out of the box. Trade-off: SMTP users must install an optional peer, and SMTP cannot run on Cloudflare Workers.
- **Subpath-only export**: Guarantees the root package graph never contains `nodemailer` or Node socket code, even in bundlers with imperfect tree-shaking. The sender still lives in `src/transports/smtp/`; only its package export is separate. Trade-off: SMTP users must import from `ts-mailkit/smtp`, not the root. Root-exporting it would likely tree-shake for unused named imports under `sideEffects: false`, but it would still make every root consumer's bundler/type resolver consider the optional peer; the subpath removes that risk entirely.
- **Lazy dynamic import**: `ts-mailkit/smtp` remains loadable without nodemailer installed; the error appears only when sending, with an install hint. Trade-off: the failure is deferred rather than module-load-time.
- **Sequential bulk sends**: Guarantees recipient privacy and matches the `IEmailSender` bulk contract. Trade-off: large lists are slower; nodemailer pooling helps, and a future `concurrency` option can be added without breaking changes.
- **No provider templates**: Honest capability boundary; `MailKit` already throws the standard `ConfigurationError`.
- **`EmailAttachment.encoding` additive field**: Removes ambiguity without breaking existing Cpaas callers; explicit `utf8` opts into plain-text encoding.
- **Shared chunks for error identity**: Multi-entry code splitting keeps `ConfigurationError`/`TransportError` class identity consistent; the packaging guard verifies it. If a future bundler configuration stops sharing core modules, add a brand-based `Symbol.hasInstance` fallback rather than duplicating error classes.

## Implementation Notes

- Implemented on 2026-12-02.
- The nodemailer loader was extracted into `src/transports/smtp/nodemailer-transporter.ts` (internal, not exported) so tests can mock the seam without adding public injection API.
- Added `test/unit/smtp-loader.test.ts` for loader module-shape and missing-peer coverage.
- Full verification passed: `check`, `typecheck`, 97 unit tests, `build`, and `check:packaging`.
