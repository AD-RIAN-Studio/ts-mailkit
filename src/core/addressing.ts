import type { EmailAddress, Recipient } from "./types.js";

const EMAIL_ADDRESS_PATTERN = /^(?:["']?([^"']+)["']?\s+)?<?([^\s<>@]+@[^\s<>@]+)>?$/;

/**
 * Parses an RFC 5322 formatted address string into an EmailAddress.
 * Supports formats such as:
 * - "user@example.com" -> { address: "user@example.com" }
 * - "Sender Name <sender@example.com>" -> { name: "Sender Name", address: "sender@example.com" }
 * - "\"Sender Name\" <sender@example.com>" -> { name: "Sender Name", address: "sender@example.com" }
 */
export function parseEmailAddress(input: string): EmailAddress {
  if (!input || typeof input !== "string") {
    return { address: "" };
  }
  const trimmed = input.trim();
  const match = trimmed.match(EMAIL_ADDRESS_PATTERN);
  if (!match) {
    return { address: trimmed };
  }
  return {
    address: match[2].trim(),
    name: match[1]?.trim() || undefined,
  };
}

/**
 * Normalizes a Recipient value into a standardized EmailAddress.
 */
export function normalizeRecipient(recipient: Recipient): EmailAddress {
  if (typeof recipient === "string") {
    return { address: recipient.trim() };
  }
  if ("email" in recipient) {
    return {
      address: (recipient.email ?? "").trim(),
      name: recipient.name?.trim(),
    };
  }
  return {
    address: (recipient.address ?? "").trim(),
    name: recipient.name?.trim(),
  };
}

/**
 * Normalizes a single or array of Recipients into an array of EmailAddress.
 */
export function normalizeRecipients(recipients?: Recipient | Recipient[]): EmailAddress[] {
  if (!recipients) return [];
  const list = Array.isArray(recipients) ? recipients : [recipients];
  return list.map(normalizeRecipient).filter((r) => r.address.length > 0);
}

/**
 * Applies a display name to a plain string recipient. Explicit recipient
 * objects keep their own name.
 */
export function applyToName(
  to: Recipient | Recipient[],
  recipientName?: string,
): Recipient | Recipient[] {
  if (typeof to === "string" && recipientName) {
    return { address: to, name: recipientName };
  }
  return to;
}

/**
 * Applies a display name to a sender, preserving the normalized address.
 */
export function applyFromName(
  from: Recipient | undefined,
  fromName?: string,
): Recipient | undefined {
  if (fromName && from) {
    const normalized = normalizeRecipient(from);
    return { address: normalized.address, name: fromName };
  }
  return from;
}
