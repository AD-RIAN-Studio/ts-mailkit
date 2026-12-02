import { ConfigurationError } from "../../core/errors.js";
import type { EmailAddress } from "../../core/types.js";

export interface SmtpAttachment {
  filename: string;
  content: string | Uint8Array;
  contentType: string;
  cid?: string;
  encoding?: "base64";
}

export interface SmtpMailMessage {
  from: EmailAddress;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  replyTo?: EmailAddress[];
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  attachments?: SmtpAttachment[];
  envelope: {
    from: string;
    to: string[];
  };
}

export interface SmtpSendInfo {
  messageId?: string;
  response?: string;
  [key: string]: unknown;
}

export interface SmtpTransporter {
  sendMail(message: SmtpMailMessage): Promise<SmtpSendInfo>;
  verify(): Promise<boolean>;
  close(): void;
}

interface NodemailerModule {
  createTransport?: (options: Record<string, unknown>) => SmtpTransporter;
  default?: {
    createTransport?: (options: Record<string, unknown>) => SmtpTransporter;
  };
}

type CreateTransport = (options: Record<string, unknown>) => SmtpTransporter;

function getCreateTransport(module: NodemailerModule): CreateTransport | undefined {
  const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

  const named = hasOwn(module, "createTransport") ? module.createTransport : undefined;
  const defaultExport = hasOwn(module, "default") ? module.default : undefined;
  const fallback =
    defaultExport && typeof defaultExport === "object" && hasOwn(defaultExport, "createTransport")
      ? defaultExport.createTransport
      : undefined;

  return named ?? fallback;
}

/**
 * Lazily loads the optional nodemailer peer and creates an SMTP transporter.
 *
 * This module is internal (not exported from `ts-mailkit/smtp`) so tests can
 * mock the loader without adding a public injection seam.
 */
export async function createNodemailerTransporter(
  options: Record<string, unknown>,
): Promise<SmtpTransporter> {
  let module: NodemailerModule;
  try {
    module = (await import("nodemailer")) as unknown as NodemailerModule;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ConfigurationError(
      `SmtpSender: The optional "nodemailer" package is required. Install it with "pnpm add nodemailer".${
        detail ? ` (${detail})` : ""
      }`,
    );
  }

  const createTransport = getCreateTransport(module);
  if (typeof createTransport !== "function") {
    throw new ConfigurationError(
      "SmtpSender: The installed nodemailer package does not expose createTransport().",
    );
  }

  const transporter = createTransport(options);
  if (!transporter || typeof transporter.sendMail !== "function") {
    throw new ConfigurationError(
      "SmtpSender: nodemailer createTransport() did not return a valid transporter.",
    );
  }

  return transporter;
}
