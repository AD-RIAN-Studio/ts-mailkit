# AGENTS.md

## Project Overview

`ts-mailkit` is a modular TypeScript library for email composition and dispatch via strictly typed Data Transfer Objects (DTOs) and pluggable `IEmailSender` transports. The core and HTTP transports have zero runtime dependencies.

- **Target runtimes**: Universal (Node.js 18+, Cloudflare Workers `workerd`, Bun, Deno, Next.js Edge). The opt-in SMTP transport requires Node.js 20+, Bun, or Deno with npm compatibility; it does not run on `workerd`.
- **Distribution format**: Dual ESM (`dist/index.js`) and CommonJS (`dist/index.cjs`) with declaration maps (`dist/index.d.ts`). The SMTP transport is a separate subpath (`dist/smtp.js` / `dist/smtp.cjs`, types at `dist/transports/smtp/index.d.ts`).
- **Main entrypoint**: `src/index.ts`. SMTP is intentionally not exported from the root barrel; import it from `ts-mailkit/smtp`.
- **Branching Strategy**: Dedicated branches per major version (e.g. `v0` for 0.x maintenance), with `main` tracking the active latest major release (v3.x).
- **Changelog Convention**: Major changelogs are tracked in `changelogs/` per major version (`changelogs/v0.md`, `changelogs/v1.md`, `changelogs/v2.md`, `changelogs/v3.md`).

---

## Essential Commands

Always use `pnpm`:

- **Format & Lint Check**: `pnpm run check` (`vp check`) or `pnpm run check:fix`
- **Lint**: `pnpm run lint` (`vp lint`)
- **Format**: `pnpm run format` (`vp fmt`)
- **Typecheck**: `pnpm run typecheck` (`tsc --noEmit`)
- **Unit & Contract Tests (all)**: `pnpm test:unit` (`vp test run test/unit`)
- **Unit Test (single file)**: `pnpm run test:unit test/unit/client.test.ts`
- **Watch Tests**: `pnpm run test:watch` (`vp test test/unit`)
- **Build**: `pnpm run build` (`vp pack && tsc --emitDeclarationOnly`)
- **Packaging Guard**: `pnpm run check:packaging` (verifies root/SMTP isolation after a build)
- **Prepublish Check**: `pnpm run prepublishOnly`

### Ad-hoc Scripts & Binaries

- Use `vpx <tool>` (for example `vpx tsx scripts/foo.ts`) or `vp exec <tool>` for locally installed binaries. Do not add `tsx` to `devDependencies`; Vite+ provides `vpx`/`vp dlx` for one-off runners.

### Verification Sequence

When verifying code changes, execute in this order:

```bash
pnpm run check && pnpm run typecheck && pnpm test:unit && pnpm run build && pnpm run check:packaging
```

---

## Architectural Boundaries

- `src/core/`: Domain models and option types (`types.ts`), address parsing and recipient normalization (`addressing.ts`), error hierarchy (`errors.ts`), and client facade (`client.ts`). Shared option bases (`MailAddressOptions`, `MailMetadataOptions`, `TrackingOptions`) and bulk/template option types live in `types.ts`; `types.ts` must stay a pure data-shape module.
- `src/transports/`: Pluggable senders implementing `IEmailSender`.
  - `src/transports/common.ts`: Helpers shared by transports (default `from` validation and bulk-result combining). Provider-specific request/response logic stays in each provider module.
  - `src/transports/cpaas/`: Zoho CPaaS (formerly ZeptoMail) HTTP adapter (`CpaasHttpSender`, uses global `fetch`). Configuration normalization lives in `settings.ts`, payload construction/chunking in `payload.ts`, and HTTP dispatch in `cpaas-sender.ts`. Rejects requests over Zoho's 500-recipient limit (to + cc + bcc) before dispatch.
  - `src/transports/smtp/`: Opt-in SMTP adapter (`SmtpSender`) backed by the optional `nodemailer` peer. Exposed only via `ts-mailkit/smtp`; never re-export it from `src/index.ts`. Custom SMTP clients implement `IEmailSender` directly.
  - `src/transports/memory/`: In-memory transport for unit/integration tests.
  - `src/transports/console/`: Terminal logger transport for dev mode.
- `src/templates/`: Strongly typed email DTO schemas (`dto/`) and `EmailTemplateFactory` (`factory.ts`).
- `src/renderers/`: Pluggable `IEmailRenderer` interface and responsive `DefaultEmailRenderer`.

---

## Toolchain & Tree-Shaking Quirks

- **Build Pipeline**: `vite.config.ts` (`pack` block) sets `dts: false` (explicit — tsdown auto-enables DTS when `package.json` has a `types` field). It builds two entries (`index` and `smtp`) with `deps.neverBundle: ["nodemailer"]`. Declarations and declaration maps are emitted strictly via `tsc --emitDeclarationOnly`. Never remove `tsc` from the `build` script.
- **`sideEffects: false`**: Configured in `package.json`. Avoid adding top-level eager instantiation, module-scope network calls, or side-effectful top-level statements.
- **Lazy Singletons**: `EmailTemplateFactory.defaultInstance` must remain a lazy getter (`get defaultInstance()`). Eager `new EmailTemplateFactory()` calls at module scope break bundler dead-code elimination.
- **Zero Runtime Dependencies**: Core and HTTP transports must rely on the standard web `fetch` API. Do not introduce runtime HTTP clients (`axios`, `node-fetch`, or vendor SDKs). The SMTP adapter is the exception: it uses `nodemailer` as an optional peer, loaded lazily and kept out of the root entry.
- **SMTP Subpath Isolation**: Never re-export `src/transports/smtp/` from `src/index.ts`. `nodemailer` must only be loaded via the dynamic import in `src/transports/smtp/nodemailer-transporter.ts`. `pnpm run check:packaging` must pass after every build.

---

## Code Conventions

- **API Structure**:
  - `mailer.sendMail({ to, template, ... })` is the canonical single-email template dispatch method.
  - `mailer.sendBulkMail({ to, template, ... })` dispatches the same rendered DTO to many recipients (provider batch endpoint where supported; the SMTP transport loops per recipient). Per-recipient content: use `sendBulkKnownTemplate` on providers that support it.
  - `mailer.sendKnownTemplate({ templateId, to, ... })` dispatches a single provider-side template.
  - `mailer.sendBulkKnownTemplate({ templateId, to, ... })` dispatches a provider-side template batch with per-recipient `mergeInfo`.
  - `mailer.sendRaw({ to, subject, html, text? })` auto-derives plain-text via `htmlToPlainText` if `text` is omitted.
  - `MailKit` is the canonical client class (created via `createMailKit(...)`).
  - `EmailTemplateDto` is the canonical DTO base interface.
  - `CpaasHttpSender` is the canonical Zoho CPaaS HTTP adapter (takes `CpaasHttpConfig`).
  - `SmtpSender` is the opt-in SMTP adapter (takes `SmtpConfig`, imported from `ts-mailkit/smtp`); it does not support provider-side templates.
  - Transports implement `IEmailSender.send(options: SendMailOptions)`; bulk/template capabilities are optional (`sendBulk`, `sendKnownTemplate`, `sendBulkKnownTemplate`).
  - `SendResult.rawResponse` carries the raw provider response.
  - `EmailAttachment.encoding` (`"base64" | "utf8"`) disambiguates string attachment content; defaults are transport-specific (Cpaas: base64, SMTP: UTF-8).
  - `buildHTMLTemplate(dto, options?)` and `buildPlainTextTemplate(dto)` produce upload-ready provider templates.
  - `parseEmailAddress(input: string): EmailAddress` is a tree-shakeable opt-in helper for RFC 5322 parsing.
- **Reference Data**: `source-data/` is gitignored historical reference data; never import from or write to `source-data/`.
- **Commits**: Follow Conventional Commits (`feat: ...`, `fix: ...`, `chore: ...`, `refactor: ...`, `test: ...`).
- **Single Source of Truth (no aliasing / no re-exports / no spaghetti)**:
  - Define each type/interface exactly once in its canonical module (e.g. parameter objects live in `src/templates/dto/index.ts`).
  - Consumers import the canonical type directly — never create `export type X = Y` aliases to match method names.
  - Never re-export imported types from intermediate modules (`factory.ts` must not `export type { ... }` what `dto/index.ts` already exports). Public entry barrels are the exception: `src/index.ts` and `src/transports/smtp/index.ts`.
  - Method signatures reference canonical names verbatim (e.g. `createNewsLetter(params: NewsletterParams)`, not `NewsLetterParams`).
- **Module Layering**: Type modules (`types.ts`, transport config types) hold data shapes only. Do not add parsers, normalizers, validators, or other free-function helpers to them; put shared addressing logic in `src/core/addressing.ts`, shared transport helpers in `src/transports/common.ts`, and provider-specific behavior in the provider module.
