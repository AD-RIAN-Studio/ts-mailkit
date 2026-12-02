import { ConfigurationError, TransportError } from "../../core/errors.js";
import {
  normalizeRecipient,
  normalizeRecipients,
  type BulkSendOptions,
  type EmailAddress,
  type EmailAttachment,
  type SendMailOptions,
  type SendResult,
} from "../../core/types.js";
import type { IEmailSender } from "../sender.interface.js";
import {
  createNodemailerTransporter,
  type SmtpAttachment,
  type SmtpMailMessage,
  type SmtpTransporter,
} from "./nodemailer-transporter.js";
import type { SmtpAuth, SmtpConfig, SmtpOAuth2Auth } from "./types.js";

/**
 * Options accepted internally by the message builder. `bounceAddress` is part
 * of `BulkSendOptions` but not `SendMailOptions`.
 */
type SmtpSendOptions = SendMailOptions & Partial<Pick<BulkSendOptions, "bounceAddress">>;

const DEFAULT_SECURE_PORT = 465;
const DEFAULT_STARTTLS_PORT = 587;

/**
 * SMTP transport backed by the optional `nodemailer` peer dependency.
 *
 * Import this transport from the opt-in subpath:
 *
 * ```ts
 * import { SmtpSender } from "ts-mailkit/smtp";
 * ```
 *
 * The root `ts-mailkit` entry never imports this module, nodemailer, or any
 * Node-only transport code.
 */
export class SmtpSender implements IEmailSender {
  readonly name = "smtp";

  private readonly defaultFrom: EmailAddress;
  private readonly transportOptions: Record<string, unknown>;

  private transporter?: SmtpTransporter;
  private transporterPromise?: Promise<SmtpTransporter>;

  constructor(config: SmtpConfig) {
    if (!config || typeof config !== "object") {
      throw new ConfigurationError("SmtpSender: Configuration object is required.");
    }
    if (!config.from) {
      throw new ConfigurationError("SmtpSender: Missing required default from address.");
    }

    this.defaultFrom = normalizeRecipient(config.from);
    if (!this.defaultFrom.address) {
      throw new ConfigurationError("SmtpSender: Configured from address must not be empty.");
    }

    const host = typeof config.host === "string" ? config.host.trim() : "";
    if (!host) {
      throw new ConfigurationError("SmtpSender: Missing or invalid host.");
    }

    if (
      config.port !== undefined &&
      (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    ) {
      throw new ConfigurationError("SmtpSender: port must be an integer between 1 and 65535.");
    }

    if (config.auth) {
      this.validateAuth(config.auth);
    }

    this.transportOptions = this.buildTransportOptions(config, host);
  }

  /**
   * Sends a single email through SMTP.
   */
  async send(options: SendMailOptions): Promise<SendResult> {
    const message = this.buildMessage(options);
    const transporter = await this.getTransporter();
    return await this.sendMessage(transporter, message);
  }

  /**
   * Sends an individual copy to every recipient sequentially.
   *
   * SMTP has no provider-side batch endpoint, so this loops over the recipient
   * list. `cc` and `bcc` are included on the first message only, ensuring they
   * receive exactly one copy. The loop stops at the first failure.
   */
  async sendBulk(options: BulkSendOptions): Promise<SendResult> {
    const recipients = normalizeRecipients(options.to);
    if (recipients.length === 0) {
      throw new TransportError("SmtpSender: At least one recipient is required for bulk sending.", {
        transportName: this.name,
      });
    }

    const transporter = await this.getTransporter();
    const results: SendResult[] = [];

    for (let index = 0; index < recipients.length; index++) {
      const recipient = recipients[index];
      const message = this.buildMessage({
        ...options,
        to: recipient,
        cc: index === 0 ? options.cc : undefined,
        bcc: index === 0 ? options.bcc : undefined,
      });

      results.push(
        await this.sendMessage(
          transporter,
          message,
          `Batch send failed for recipient ${index + 1} of ${recipients.length} (${recipient.address})`,
        ),
      );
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

  /**
   * Verifies the SMTP connection and authentication without sending an email.
   */
  async verify(): Promise<boolean> {
    const transporter = await this.getTransporter();
    try {
      return await transporter.verify();
    } catch (err) {
      throw this.wrapError(err, "Connection verification failed");
    }
  }

  /**
   * Closes the underlying nodemailer transporter. A later send creates a new one.
   */
  close(): void {
    this.transporter?.close();
    this.transporter = undefined;
    this.transporterPromise = undefined;
  }

  private async sendMessage(
    transporter: SmtpTransporter,
    message: SmtpMailMessage,
    context?: string,
  ): Promise<SendResult> {
    try {
      const info = await transporter.sendMail(message);
      return {
        success: true,
        messageId: info?.messageId,
        rawResponse: info,
      };
    } catch (err) {
      throw this.wrapError(err, context);
    }
  }

  private async getTransporter(): Promise<SmtpTransporter> {
    if (this.transporter) {
      return this.transporter;
    }
    if (!this.transporterPromise) {
      this.transporterPromise = this.createTransporter();
    }

    try {
      this.transporter = await this.transporterPromise;
      return this.transporter;
    } catch (err) {
      // Allow a later call to retry after a failed import or initialization.
      this.transporterPromise = undefined;
      throw err;
    }
  }

  private async createTransporter(): Promise<SmtpTransporter> {
    return await createNodemailerTransporter(this.transportOptions);
  }

  private buildMessage(options: SmtpSendOptions): SmtpMailMessage {
    const from = normalizeRecipient(options.from ?? this.defaultFrom);
    if (!from.address) {
      throw new ConfigurationError("SmtpSender: The from address must not be empty.");
    }

    const to = normalizeRecipients(options.to);
    if (to.length === 0) {
      throw new TransportError("SmtpSender: At least one recipient is required.", {
        transportName: this.name,
      });
    }

    const cc = normalizeRecipients(options.cc);
    const bcc = normalizeRecipients(options.bcc);
    const replyTo = normalizeRecipients(options.replyTo);
    const bounceAddress = options.bounceAddress?.trim();

    const envelopeTo = [...to, ...cc, ...bcc].map((recipient) => recipient.address);

    const message: SmtpMailMessage = {
      from,
      to,
      subject: options.subject,
      html: options.html,
      envelope: {
        from: bounceAddress || from.address,
        to: envelopeTo,
      },
    };

    if (cc.length > 0) {
      message.cc = cc;
    }
    if (bcc.length > 0) {
      message.bcc = bcc;
    }
    if (replyTo.length > 0) {
      message.replyTo = replyTo;
    }
    if (options.text !== undefined) {
      message.text = options.text;
    }
    if (options.headers) {
      message.headers = options.headers;
    }
    if (options.attachments?.length) {
      message.attachments = options.attachments.map((attachment) =>
        this.toSmtpAttachment(attachment),
      );
    }

    return message;
  }

  private toSmtpAttachment(attachment: EmailAttachment): SmtpAttachment {
    const smtpAttachment: SmtpAttachment = {
      filename: attachment.filename,
      content: attachment.content,
      contentType: attachment.mimeType || attachment.contentType || "application/octet-stream",
    };

    if (attachment.cid) {
      smtpAttachment.cid = attachment.cid;
    }
    if (typeof attachment.content === "string" && attachment.encoding === "base64") {
      smtpAttachment.encoding = "base64";
    }

    return smtpAttachment;
  }

  private buildTransportOptions(config: SmtpConfig, host: string): Record<string, unknown> {
    const secure = config.secure ?? config.port === DEFAULT_SECURE_PORT;
    const port = config.port ?? (secure ? DEFAULT_SECURE_PORT : DEFAULT_STARTTLS_PORT);

    const options: Record<string, unknown> = {
      host,
      port,
      secure,
    };

    if (config.auth) options.auth = config.auth;
    if (config.tls) options.tls = config.tls;
    if (config.ignoreTLS !== undefined) options.ignoreTLS = config.ignoreTLS;
    if (config.requireTLS !== undefined) options.requireTLS = config.requireTLS;
    if (config.name !== undefined) options.name = config.name;
    if (config.localAddress !== undefined) options.localAddress = config.localAddress;
    if (config.connectionTimeout !== undefined) {
      options.connectionTimeout = config.connectionTimeout;
    }
    if (config.greetingTimeout !== undefined) options.greetingTimeout = config.greetingTimeout;
    if (config.socketTimeout !== undefined) options.socketTimeout = config.socketTimeout;
    if (config.dnsTimeout !== undefined) options.dnsTimeout = config.dnsTimeout;
    if (config.pool !== undefined) options.pool = config.pool;
    if (config.maxConnections !== undefined) options.maxConnections = config.maxConnections;
    if (config.maxMessages !== undefined) options.maxMessages = config.maxMessages;
    if (config.dkim !== undefined) options.dkim = config.dkim;
    if (config.logger !== undefined) options.logger = config.logger;
    if (config.debug !== undefined) options.debug = config.debug;

    return options;
  }

  private validateAuth(auth: SmtpAuth): void {
    if (this.isOAuth2Auth(auth)) {
      if (
        !auth.user?.trim() ||
        !auth.clientId?.trim() ||
        !auth.clientSecret ||
        !auth.refreshToken
      ) {
        throw new ConfigurationError(
          "SmtpSender: OAuth2 authentication requires user, clientId, clientSecret, and refreshToken.",
        );
      }
      return;
    }

    if (!auth.user?.trim() || !auth.pass) {
      throw new ConfigurationError(
        "SmtpSender: SMTP authentication requires non-empty user and pass.",
      );
    }
  }

  private isOAuth2Auth(auth: SmtpAuth): auth is SmtpOAuth2Auth {
    return "type" in auth && auth.type === "OAuth2";
  }

  private wrapError(err: unknown, context?: string): TransportError {
    const smtpError = err as {
      message?: string;
      responseCode?: number;
      response?: string;
    };
    const detail = smtpError?.message || (err instanceof Error ? err.message : String(err));
    const prefix = context ? `SmtpSender: ${context}` : "SmtpSender: Failed to send email";

    return new TransportError(`${prefix} - ${detail}`, {
      transportName: this.name,
      statusCode: typeof smtpError?.responseCode === "number" ? smtpError.responseCode : undefined,
      responseBody: typeof smtpError?.response === "string" ? smtpError.response : undefined,
      rawResponse: err,
      cause: err,
    });
  }
}
