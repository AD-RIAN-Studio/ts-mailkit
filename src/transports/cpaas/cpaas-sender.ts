import { ConfigurationError, TransportError } from "../../core/errors.js";
import type {
  BulkKnownTemplateSendOptions,
  BulkSendOptions,
  KnownTemplateSendOptions,
  SendMailOptions,
  SendResult,
} from "../../core/types.js";
import { combineBulkResults } from "../common.js";
import type { IEmailSender } from "../sender.interface.js";
import { CpaasPayloadBuilder } from "./payload.js";
import { CPAAS_DISPLAY_NAME, CPAAS_TRANSPORT_NAME, CpaasSettings } from "./settings.js";
import type { CpaasHttpConfig } from "./types.js";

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
  readonly name = CPAAS_TRANSPORT_NAME;

  private readonly settings: CpaasSettings;
  private readonly payloads: CpaasPayloadBuilder;
  private readonly fetchImpl: typeof fetch;

  constructor(config: CpaasHttpConfig) {
    this.settings = CpaasSettings.fromConfig(config);
    this.payloads = new CpaasPayloadBuilder(this.settings);

    const fetchImpl = config.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw new ConfigurationError(
        `${CPAAS_DISPLAY_NAME}: No global fetch implementation found. Pass a custom fetch to CpaasHttpConfig if running on Node < 18.`,
      );
    }
    // Bind: detached fetch throws "Illegal invocation" on strict-this runtimes (undici/workerd).
    this.fetchImpl = fetchImpl.bind(globalThis);
  }

  /**
   * Dispatches a single raw email using Zoho CPaaS API.
   */
  async send(options: SendMailOptions): Promise<SendResult> {
    const payload = this.payloads.buildSendPayload(options);
    return await this.post(`${this.settings.apiBase}/email`, payload);
  }

  /**
   * Dispatches a batch of a single raw email content to many recipients.
   * The provider delivers an individual copy to each recipient.
   *
   * Set `loopBatch: true` to split batches over Zoho's 500-recipient limit
   * into sequential requests instead of throwing.
   */
  async sendBulk(options: BulkSendOptions): Promise<SendResult> {
    const payloads = this.payloads.buildSendBulkPayloads(options);
    return await this.postMany(`${this.settings.apiBase}/email/batch`, payloads);
  }

  /**
   * Dispatches a single email using a provider-side template.
   */
  async sendKnownTemplate(options: KnownTemplateSendOptions): Promise<SendResult> {
    const payload = this.payloads.buildTemplatePayload(options);
    return await this.post(`${this.settings.apiBase}/email/template`, payload);
  }

  /**
   * Dispatches a batch of emails using a provider-side template, with
   * optional per-recipient merge data.
   *
   * Set `loopBatch: true` to split batches over Zoho's 500-recipient limit
   * into sequential requests instead of throwing.
   */
  async sendBulkKnownTemplate(options: BulkKnownTemplateSendOptions): Promise<SendResult> {
    const payloads = this.payloads.buildBatchTemplatePayloads(options);
    return await this.postMany(`${this.settings.apiBase}/email/template/batch`, payloads);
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
          Authorization: this.settings.authHeader,
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      throw new TransportError(
        `${CPAAS_DISPLAY_NAME}: Network request failed: ${err instanceof Error ? err.message : String(err)}`,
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

      throw new TransportError(`${CPAAS_DISPLAY_NAME}: Failed to send email - ${errorMessage}`, {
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
          `${CPAAS_DISPLAY_NAME}: Batch request ${i + 1} of ${payloads.length} failed - ${reason}`,
          {
            transportName: this.name,
            ...details,
            cause: err,
          },
        );
      }
    }

    return combineBulkResults(results);
  }
}
