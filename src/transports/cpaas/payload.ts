import { normalizeRecipient, normalizeRecipients } from "../../core/addressing.js";
import { TransportError } from "../../core/errors.js";
import type {
  BulkKnownTemplateSendOptions,
  BulkSendOptions,
  EmailAddress,
  EmailAttachment,
  KnownTemplateSendOptions,
  Recipient,
  SendMailOptions,
} from "../../core/types.js";
import { CPAAS_DISPLAY_NAME, CPAAS_TRANSPORT_NAME, type CpaasSettings } from "./settings.js";
import type {
  CpaasAddressObject,
  CpaasAttachmentPayload,
  CpaasBatchSendPayload,
  CpaasBatchTemplateSendPayload,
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

/** Options accepted by {@link CpaasPayloadBuilder.applyCommon}. */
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
 * Builds Zoho CPaaS request payloads from the library's canonical options.
 *
 * Recipient validation and loop splitting live here so the HTTP sender only
 * owns transport lifecycle and request dispatch.
 */
export class CpaasPayloadBuilder {
  constructor(private readonly settings: CpaasSettings) {}

  buildSendPayload(options: SendMailOptions): CpaasSendPayload {
    this.assertRecipientLimit(options.to, options.cc, options.bcc);

    const toRecipients = normalizeRecipients(options.to);
    if (toRecipients.length === 0) {
      throw this.noRecipientError();
    }

    const resolvedFrom = this.resolveFrom(options.from);
    const payload: CpaasSendPayload = {
      from: {
        address: resolvedFrom.address,
        name: resolvedFrom.name,
      },
      to: toRecipients.map((recipient) => this.toRecipientWrapper(recipient)),
      subject: options.subject,
      htmlbody: options.html,
      textbody: options.text,
    };

    this.applyCommon(payload, options);
    return payload;
  }

  buildSendBulkPayloads(options: BulkSendOptions): CpaasBatchSendPayload[] {
    const toRecipients = normalizeRecipients(options.to);
    if (toRecipients.length === 0) {
      throw this.noRecipientError();
    }

    const chunks = this.splitRecipientChunks(
      toRecipients,
      normalizeRecipients(options.cc),
      normalizeRecipients(options.bcc),
      options.loopBatch,
    );
    const resolvedFrom = this.resolveFrom(options.from);

    return chunks.map((chunk) => {
      const payload: CpaasBatchSendPayload = {
        from: {
          address: resolvedFrom.address,
          name: resolvedFrom.name,
        },
        to: chunk.to.map((recipient) => this.toRecipientWrapper(recipient)),
        subject: options.subject,
        htmlbody: options.html,
        textbody: options.text,
      };

      this.applyCommon(payload, options, chunk);
      return payload;
    });
  }

  buildTemplatePayload(options: KnownTemplateSendOptions): CpaasTemplateSendPayload {
    this.assertRecipientLimit(options.to, options.cc, options.bcc);

    const toRecipients = normalizeRecipients(options.to);
    if (toRecipients.length === 0) {
      throw this.noRecipientError();
    }

    const resolvedFrom = this.resolveFrom(options.from);
    const payload: CpaasTemplateSendPayload = {
      ...this.templateRef(options.templateId),
      from: {
        address: resolvedFrom.address,
        name: resolvedFrom.name,
      },
      to: toRecipients.map((recipient) => this.toRecipientWrapper(recipient)),
    };

    if (options.mergeInfo) {
      payload.merge_info = options.mergeInfo;
    }

    this.applyCommon(payload, options);
    return payload;
  }

  buildBatchTemplatePayloads(
    options: BulkKnownTemplateSendOptions,
  ): CpaasBatchTemplateSendPayload[] {
    if (!options.to || options.to.length === 0) {
      throw this.noRecipientError();
    }

    const chunks = this.splitRecipientChunks(
      options.to,
      normalizeRecipients(options.cc),
      normalizeRecipients(options.bcc),
      options.loopBatch,
    );
    const resolvedFrom = this.resolveFrom(options.from);

    return chunks.map((chunk) => {
      const payload: CpaasBatchTemplateSendPayload = {
        ...this.templateRef(options.templateId),
        from: {
          address: resolvedFrom.address,
          name: resolvedFrom.name,
        },
        to: chunk.to.map((recipient) => ({
          email_address: { address: recipient.address, name: recipient.name || "" },
          ...(recipient.mergeInfo ? { merge_info: recipient.mergeInfo } : {}),
        })),
      };

      this.applyCommon(payload, options, chunk);
      return payload;
    });
  }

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
        `${CPAAS_DISPLAY_NAME}: Too many recipients (${total}). Zoho CPaaS accepts at most ${CPAAS_MAX_RECIPIENTS} recipients per request across to, cc, and bcc.`,
        { transportName: CPAAS_TRANSPORT_NAME },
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
        `${CPAAS_DISPLAY_NAME}: Too many recipients (${total}). Zoho CPaaS accepts at most ${CPAAS_MAX_RECIPIENTS} recipients per request across to, cc, and bcc. Pass loopBatch: true to split the batch into sequential requests.`,
        { transportName: CPAAS_TRANSPORT_NAME },
      );
    }

    const fixedRecipients = cc.length + bcc.length;
    if (fixedRecipients >= CPAAS_MAX_RECIPIENTS) {
      throw new TransportError(
        `${CPAAS_DISPLAY_NAME}: Cannot loop batch because cc and bcc total ${fixedRecipients} recipients, leaving no room for a to recipient in a request. Split the cc and bcc recipients manually.`,
        { transportName: CPAAS_TRANSPORT_NAME },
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

  private resolveFrom(from?: Recipient): EmailAddress {
    return from ? normalizeRecipient(from) : this.settings.defaultFrom;
  }

  private toRecipientWrapper(recipient: EmailAddress): CpaasRecipientWrapper {
    return {
      email_address: { address: recipient.address, name: recipient.name || "" },
    };
  }

  private templateRef(templateId: string): { template_key?: string; template_alias?: string } {
    return this.settings.preferTemplateAlias
      ? { template_alias: templateId }
      : { template_key: templateId };
  }

  private applyCommon(
    payload: CommonPayloadFields,
    options: CommonOptions,
    recipientOverride?: { cc: EmailAddress[]; bcc: EmailAddress[] },
  ): void {
    const ccList = recipientOverride ? recipientOverride.cc : normalizeRecipients(options.cc);
    if (ccList.length > 0) {
      payload.cc = ccList.map((recipient) => this.toRecipientWrapper(recipient));
    }

    const bccList = recipientOverride ? recipientOverride.bcc : normalizeRecipients(options.bcc);
    if (bccList.length > 0) {
      payload.bcc = bccList.map((recipient) => this.toRecipientWrapper(recipient));
    }

    if (options.replyTo) {
      const replyToList = normalizeRecipients(options.replyTo);
      if (replyToList.length > 0) {
        payload.reply_to = replyToList.map((recipient) => ({
          address: recipient.address,
          name: recipient.name,
        }));
      }
    }

    if (options.attachments && options.attachments.length > 0) {
      payload.attachments = options.attachments.map((attachment) =>
        this.toAttachmentPayload(attachment),
      );
    }

    if (options.trackClicks !== undefined) payload.track_clicks = options.trackClicks;
    if (options.trackOpens !== undefined) payload.track_opens = options.trackOpens;
    if (options.bounceAddress !== undefined) payload.bounce_address = options.bounceAddress;
    if (options.clientReference !== undefined) payload.client_reference = options.clientReference;
  }

  private toAttachmentPayload(attachment: EmailAttachment): CpaasAttachmentPayload {
    let contentBase64: string;
    if (typeof attachment.content === "string") {
      contentBase64 =
        attachment.encoding === "utf8"
          ? this.encodeBase64(new TextEncoder().encode(attachment.content))
          : attachment.content;
    } else {
      contentBase64 = this.encodeBase64(attachment.content);
    }

    return {
      name: attachment.filename,
      content: contentBase64,
      mime_type: attachment.mimeType || attachment.contentType || "application/octet-stream",
      cid: attachment.cid,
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

  private noRecipientError(): TransportError {
    return new TransportError(
      `${CPAAS_DISPLAY_NAME}: At least one recipient (to) must be specified.`,
      { transportName: CPAAS_TRANSPORT_NAME },
    );
  }
}
