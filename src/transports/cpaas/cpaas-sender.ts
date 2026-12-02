import { ConfigurationError, TransportError } from "../../core/errors.js";
import {
  normalizeRecipient,
  normalizeRecipients,
  type EmailAddress,
  type EmailAttachment,
  type Recipient,
  type SendMailOptions,
  type SendResult,
} from "../../core/types.js";
import type {
  BulkKnownTemplateSendOptions,
  BulkSendOptions,
  KnownTemplateSendOptions,
} from "../../core/types.js";
import type { IEmailSender } from "../sender.interface.js";
import type {
  CpaasAddressObject,
  CpaasAttachmentPayload,
  CpaasBatchSendPayload,
  CpaasBatchTemplateSendPayload,
  CpaasHttpConfig,
  CpaasRecipientWrapper,
  CpaasSendPayload,
  CpaasTemplateSendPayload,
} from "./types.js";

/**
 * Zoho CPaaS accepts at most 500 recipients per request, counted across
 * `to`, `cc`, and `bcc`.
 */
const CPAAS_MAX_RECIPIENTS = 500;

/** Fields shared by every CPaaS request payload. */
interface CommonPayloadFields {
  cc?: CpaasRecipientWrapper[];
  bcc?: CpaasRecipientWrapper[];
  reply_to?: CpaasAddressObject[];
  attachments?: CpaasAttachmentPayload[];
  track_clicks?: boolean;
  track_opens?: boolean;
  bounce_address?: string;
  client_reference?: string;
}

/** Options accepted by {@link CpaasHttpSender.applyCommon}. */
interface CommonOptions {
  cc?: Recipient | Recipient[];
  bcc?: Recipient | Recipient[];
  replyTo?: Recipient | Recipient[];
  attachments?: EmailAttachment[];
  trackClicks?: boolean;
  trackOpens?: boolean;
  bounceAddress?: string;
  clientReference?: string;
}

/** One request's worth of recipients produced by batch splitting. */
interface RecipientChunk<T> {
  to: T[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
}

/**
 * Zoho CPaaS transactional email HTTP transport adapter.
 *
 * Uses the standard global `fetch` API for zero-dependency, universal edge
 * compatibility (Node.js, Bun, Deno, Cloudflare Workers).
 *
 * Supports:
 * - `send` — single raw email (`POST /v1.1/email`)
 * - `sendBulk` — batch raw email (`POST /v1.1/email/batch`)
 * - `sendKnownTemplate` — single template email (`POST /v1.1/email/template`)
 * - `sendBulkKnownTemplate` — batch template email (`POST /v1.1/email/template/batch`)
 *
 * Requests exceeding Zoho's 500-recipient limit (across `to`, `cc`, and `bcc`)
 * are rejected before any network call is made unless `loopBatch` is enabled on
 * a bulk send, in which case the batch is split across sequential requests.
 */
export class CpaasHttpSender implements IEmailSender {
  readonly name = "cpaas";

  private readonly apiBase: string;
  private readonly authHeader: string;
  private readonly defaultFrom: { address: string; name?: string };
  private readonly preferTemplateAlias: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(config: CpaasHttpConfig) {
    if (!config.apiToken || typeof config.apiToken !== "string") {
      throw new ConfigurationError("CpaasHttpSender: Missing or invalid apiToken.");
    }
    if (!config.from) {
      throw new ConfigurationError("CpaasHttpSender: Missing required default from address.");
    }

    const host = (config.apiHost || "cpaas.zoho.com")
      .replace(/^https?:\/\//, "")
      .replace(/\/+$/, "");
    this.apiBase = `https://${host}/v1.1`;

    // Normalize auth token header. If the caller already included "Zoho-", use as is.
    const token = config.apiToken.trim();
    this.authHeader = token.startsWith("Zoho-") ? token : `Zoho-enczapikey ${token}`;

    this.defaultFrom = normalizeRecipient(config.from);
    if (!this.defaultFrom.address) {
      throw new ConfigurationError("CpaasHttpSender: Configured from address must not be empty.");
    }

    this.preferTemplateAlias = config.preferTemplateAlias ?? false;

    const fetchImpl = config.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw new ConfigurationError(
        "CpaasHttpSender: No global fetch implementation found. Pass a custom fetch to CpaasHttpConfig if running on Node < 18.",
      );
    }
    // Bind: detached fetch throws "Illegal invocation" on strict-this runtimes (undici/workerd).
    this.fetchImpl = fetchImpl.bind(globalThis);
  }

  /**
   * Dispatches a single raw email using Zoho CPaaS API.
   */
  async send(options: SendMailOptions): Promise<SendResult> {
    const payload = this.buildSendPayload(options);
    return await this.post(`${this.apiBase}/email`, payload);
  }

  /**
   * Dispatches a batch of a single raw email content to many recipients.
   * The provider delivers an individual copy to each recipient.
   *
   * Set `loopBatch: true` to split batches over Zoho's 500-recipient limit
   * into sequential requests instead of throwing.
   */
  async sendBulk(options: BulkSendOptions): Promise<SendResult> {
    const payloads = this.buildSendBulkPayloads(options);
    return await this.postMany(`${this.apiBase}/email/batch`, payloads);
  }

  /**
   * Dispatches a single email using a provider-side template.
   */
  async sendKnownTemplate(options: KnownTemplateSendOptions): Promise<SendResult> {
    const payload = this.buildTemplatePayload(options);
    return await this.post(`${this.apiBase}/email/template`, payload);
  }

  /**
   * Dispatches a batch of emails using a provider-side template, with
   * optional per-recipient merge data.
   *
   * Set `loopBatch: true` to split batches over Zoho's 500-recipient limit
   * into sequential requests instead of throwing.
   */
  async sendBulkKnownTemplate(options: BulkKnownTemplateSendOptions): Promise<SendResult> {
    const payloads = this.buildBatchTemplatePayloads(options);
    return await this.postMany(`${this.apiBase}/email/template/batch`, payloads);
  }

  // ─── Payload builders ──────────────────────────────────────────────────────

  /**
   * Guards against requests that exceed Zoho CPaaS's per-request recipient
   * limit, counted across `to`, `cc`, and `bcc`.
   */
  private assertRecipientLimit(
    to: Recipient | Recipient[],
    cc?: Recipient | Recipient[],
    bcc?: Recipient | Recipient[],
  ): void {
    const total =
      normalizeRecipients(to).length +
      normalizeRecipients(cc).length +
      normalizeRecipients(bcc).length;

    if (total > CPAAS_MAX_RECIPIENTS) {
      throw new TransportError(
        `CpaasHttpSender: Too many recipients (${total}). Zoho CPaaS accepts at most ${CPAAS_MAX_RECIPIENTS} recipients per request across to, cc, and bcc.`,
        { transportName: this.name },
      );
    }
  }

  /**
   * Splits recipients into provider-sized requests when `loopBatch` is set.
   *
   * `cc` and `bcc` are kept on the first request only, so those recipients
   * receive exactly one copy. Subsequent requests carry `to` recipients only.
   */
  private splitRecipientChunks<T>(
    to: T[],
    cc: EmailAddress[],
    bcc: EmailAddress[],
    loopBatch?: boolean,
  ): RecipientChunk<T>[] {
    const total = to.length + cc.length + bcc.length;
    if (total <= CPAAS_MAX_RECIPIENTS) {
      return [{ to, cc, bcc }];
    }

    if (!loopBatch) {
      throw new TransportError(
        `CpaasHttpSender: Too many recipients (${total}). Zoho CPaaS accepts at most ${CPAAS_MAX_RECIPIENTS} recipients per request across to, cc, and bcc. Pass loopBatch: true to split the batch into sequential requests.`,
        { transportName: this.name },
      );
    }

    const fixedRecipients = cc.length + bcc.length;
    if (fixedRecipients >= CPAAS_MAX_RECIPIENTS) {
      throw new TransportError(
        `CpaasHttpSender: Cannot loop batch because cc and bcc total ${fixedRecipients} recipients, leaving no room for a to recipient in a request. Split the cc and bcc recipients manually.`,
        { transportName: this.name },
      );
    }

    const chunks: RecipientChunk<T>[] = [];
    let offset = 0;

    while (offset < to.length) {
      const isFirst = chunks.length === 0;
      const capacity = CPAAS_MAX_RECIPIENTS - (isFirst ? fixedRecipients : 0);
      const chunkTo = to.slice(offset, offset + capacity);

      chunks.push({
        to: chunkTo,
        cc: isFirst ? cc : [],
        bcc: isFirst ? bcc : [],
      });
      offset += chunkTo.length;
    }

    return chunks;
  }

  private buildSendPayload(options: SendMailOptions): CpaasSendPayload {
    this.assertRecipientLimit(options.to, options.cc, options.bcc);

    const toRecipients = normalizeRecipients(options.to);
    if (toRecipients.length === 0) {
      throw new TransportError("CpaasHttpSender: At least one recipient (to) must be specified.", {
        transportName: this.name,
      });
    }

    const resolvedFrom = options.from ? normalizeRecipient(options.from) : this.defaultFrom;

    const payload: CpaasSendPayload = {
      from: {
        address: resolvedFrom.address,
        name: resolvedFrom.name,
      },
      to: toRecipients.map((r) => ({
        email_address: { address: r.address, name: r.name || "" },
      })),
      subject: options.subject,
      htmlbody: options.html,
      textbody: options.text,
    };

    this.applyCommon(payload, options);
    return payload;
  }

  private buildSendBulkPayloads(options: BulkSendOptions): CpaasBatchSendPayload[] {
    const toRecipients = normalizeRecipients(options.to);
    if (toRecipients.length === 0) {
      throw new TransportError("CpaasHttpSender: At least one recipient (to) must be specified.", {
        transportName: this.name,
      });
    }

    const chunks = this.splitRecipientChunks(
      toRecipients,
      normalizeRecipients(options.cc),
      normalizeRecipients(options.bcc),
      options.loopBatch,
    );
    const resolvedFrom = options.from ? normalizeRecipient(options.from) : this.defaultFrom;

    return chunks.map((chunk) => {
      const payload: CpaasBatchSendPayload = {
        from: {
          address: resolvedFrom.address,
          name: resolvedFrom.name,
        },
        to: chunk.to.map((r) => ({
          email_address: { address: r.address, name: r.name || "" },
        })),
        subject: options.subject,
        htmlbody: options.html,
        textbody: options.text,
      };

      this.applyCommon(payload, options, chunk);
      return payload;
    });
  }

  private buildTemplatePayload(options: KnownTemplateSendOptions): CpaasTemplateSendPayload {
    this.assertRecipientLimit(options.to, options.cc, options.bcc);

    const toRecipients = normalizeRecipients(options.to);
    if (toRecipients.length === 0) {
      throw new TransportError("CpaasHttpSender: At least one recipient (to) must be specified.", {
        transportName: this.name,
      });
    }

    const resolvedFrom = options.from ? normalizeRecipient(options.from) : this.defaultFrom;

    const payload: CpaasTemplateSendPayload = {
      ...this.templateRef(options.templateId),
      from: {
        address: resolvedFrom.address,
        name: resolvedFrom.name,
      },
      to: toRecipients.map((r) => ({
        email_address: { address: r.address, name: r.name || "" },
      })),
    };

    if (options.mergeInfo) {
      payload.merge_info = options.mergeInfo;
    }

    this.applyCommon(payload, options);
    return payload;
  }

  private buildBatchTemplatePayloads(
    options: BulkKnownTemplateSendOptions,
  ): CpaasBatchTemplateSendPayload[] {
    if (!options.to || options.to.length === 0) {
      throw new TransportError("CpaasHttpSender: At least one recipient (to) must be specified.", {
        transportName: this.name,
      });
    }

    const chunks = this.splitRecipientChunks(
      options.to,
      normalizeRecipients(options.cc),
      normalizeRecipients(options.bcc),
      options.loopBatch,
    );
    const resolvedFrom = options.from ? normalizeRecipient(options.from) : this.defaultFrom;

    return chunks.map((chunk) => {
      const payload: CpaasBatchTemplateSendPayload = {
        ...this.templateRef(options.templateId),
        from: {
          address: resolvedFrom.address,
          name: resolvedFrom.name,
        },
        to: chunk.to.map((r) => ({
          email_address: { address: r.address, name: r.name || "" },
          ...(r.mergeInfo ? { merge_info: r.mergeInfo } : {}),
        })),
      };

      this.applyCommon(payload, options, chunk);
      return payload;
    });
  }

  private templateRef(templateId: string): { template_key?: string; template_alias?: string } {
    return this.preferTemplateAlias ? { template_alias: templateId } : { template_key: templateId };
  }

  private applyCommon(
    payload: CommonPayloadFields,
    options: CommonOptions,
    recipientOverride?: { cc: EmailAddress[]; bcc: EmailAddress[] },
  ): void {
    const ccList = recipientOverride ? recipientOverride.cc : normalizeRecipients(options.cc);
    if (ccList.length > 0) {
      payload.cc = ccList.map((r) => ({
        email_address: { address: r.address, name: r.name || "" },
      }));
    }

    const bccList = recipientOverride ? recipientOverride.bcc : normalizeRecipients(options.bcc);
    if (bccList.length > 0) {
      payload.bcc = bccList.map((r) => ({
        email_address: { address: r.address, name: r.name || "" },
      }));
    }

    if (options.replyTo) {
      const replyToList = normalizeRecipients(options.replyTo);
      if (replyToList.length > 0) {
        payload.reply_to = replyToList.map((r) => ({
          address: r.address,
          name: r.name,
        }));
      }
    }

    if (options.attachments && options.attachments.length > 0) {
      payload.attachments = options.attachments.map((att) => this.toAttachmentPayload(att));
    }

    if (options.trackClicks !== undefined) payload.track_clicks = options.trackClicks;
    if (options.trackOpens !== undefined) payload.track_opens = options.trackOpens;
    if (options.bounceAddress !== undefined) payload.bounce_address = options.bounceAddress;
    if (options.clientReference !== undefined) payload.client_reference = options.clientReference;
  }

  private toAttachmentPayload(att: EmailAttachment): CpaasAttachmentPayload {
    let contentBase64: string;
    if (typeof att.content === "string") {
      contentBase64 =
        att.encoding === "utf8"
          ? this.encodeBase64(new TextEncoder().encode(att.content))
          : att.content;
    } else {
      contentBase64 = this.encodeBase64(att.content);
    }

    return {
      name: att.filename,
      content: contentBase64,
      mime_type: att.mimeType || att.contentType || "application/octet-stream",
      cid: att.cid,
    };
  }

  /**
   * Encodes binary content as base64 using Buffer when available, with a btoa
   * fallback for browser/edge runtimes.
   */
  private encodeBase64(content: Uint8Array): string {
    if (typeof Buffer !== "undefined") {
      return Buffer.from(content).toString("base64");
    }

    let binary = "";
    const bytes = new Uint8Array(content);
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  // ─── HTTP ──────────────────────────────────────────────────────────────────

  private async post(url: string, payload: unknown): Promise<SendResult> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: this.authHeader,
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      throw new TransportError(
        `CpaasHttpSender: Network request failed: ${err instanceof Error ? err.message : String(err)}`,
        {
          transportName: this.name,
          cause: err,
        },
      );
    }

    const responseText = await response.text();
    let responseData: any;
    try {
      responseData = responseText ? JSON.parse(responseText) : {};
    } catch {
      responseData = { raw: responseText };
    }

    if (!response.ok) {
      const errorMessage =
        responseData?.data?.message ||
        responseData?.error?.message ||
        responseData?.message ||
        `HTTP ${response.status}: ${responseText || response.statusText}`;

      throw new TransportError(`CpaasHttpSender: Failed to send email - ${errorMessage}`, {
        transportName: this.name,
        statusCode: response.status,
        responseBody: responseText,
        rawResponse: responseData,
      });
    }

    // Single-send responses carry `message_id`; batch/template responses carry
    // `code`/`message` entries.
    const messageId = responseData?.data?.[0]?.message_id;

    return {
      success: true,
      messageId,
      rawResponse: responseData,
    };
  }

  /**
   * Posts one or more batch payloads sequentially. A single payload preserves
   * the provider response shape; multiple payloads expose the provider
   * responses as an array in request order.
   */
  private async postMany(url: string, payloads: unknown[]): Promise<SendResult> {
    const results: SendResult[] = [];

    for (let i = 0; i < payloads.length; i++) {
      try {
        results.push(await this.post(url, payloads[i]));
      } catch (err) {
        if (payloads.length === 1) {
          throw err;
        }

        const message = err instanceof Error ? err.message : String(err);
        const reason = message.replace(/^CpaasHttpSender:\s*/, "");
        const details =
          err instanceof TransportError
            ? {
                statusCode: err.statusCode,
                responseBody: err.responseBody,
                rawResponse: err.rawResponse,
              }
            : {};

        throw new TransportError(
          `CpaasHttpSender: Batch request ${i + 1} of ${payloads.length} failed - ${reason}`,
          {
            transportName: this.name,
            ...details,
            cause: err,
          },
        );
      }
    }

    if (results.length === 1) {
      return results[0];
    }

    return {
      success: true,
      messageId: results.find((result) => result.messageId)?.messageId,
      rawResponse: results.map((result) => result.rawResponse),
    };
  }
}
