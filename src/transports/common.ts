import { normalizeRecipient } from "../core/addressing.js";
import { ConfigurationError } from "../core/errors.js";
import type { EmailAddress, Recipient, SendResult } from "../core/types.js";

/**
 * Validates and normalizes a transport's default `from` address.
 *
 * Keeps the two configuration errors identical across transports: a missing
 * value and a value that normalizes to an empty address.
 */
export function normalizeDefaultFrom(
  from: Recipient | undefined,
  transportName: string,
): EmailAddress {
  if (!from) {
    throw new ConfigurationError(`${transportName}: Missing required default from address.`);
  }

  const normalized = normalizeRecipient(from);
  if (!normalized.address) {
    throw new ConfigurationError(`${transportName}: Configured from address must not be empty.`);
  }

  return normalized;
}

/**
 * Combines per-request or per-recipient results into the canonical bulk
 * response shape. A single result is returned unchanged; multiple results
 * expose their raw provider responses as an array in send order.
 */
export function combineBulkResults(results: SendResult[]): SendResult {
  if (results.length === 1) {
    return results[0];
  }

  return {
    success: true,
    messageId: results.find((result) => result.messageId)?.messageId,
    rawResponse: results.map((result) => result.rawResponse),
  };
}
