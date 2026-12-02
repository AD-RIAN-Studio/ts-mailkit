import { ConfigurationError } from "../../core/errors.js";
import type { EmailAddress } from "../../core/types.js";
import { normalizeDefaultFrom } from "../common.js";
import type { CpaasHttpConfig } from "./types.js";

/** Stable transport identifier used in results and errors. */
export const CPAAS_TRANSPORT_NAME = "cpaas";

/** User-facing transport name used as an error-message prefix. */
export const CPAAS_DISPLAY_NAME = "CpaasHttpSender";

/**
 * Validated, normalized CPaaS configuration.
 *
 * Construction is limited to {@link CpaasSettings.fromConfig} so every sender
 * uses the same validation and normalization rules.
 */
export class CpaasSettings {
  private constructor(
    readonly apiBase: string,
    readonly authHeader: string,
    readonly defaultFrom: EmailAddress,
    readonly preferTemplateAlias: boolean,
  ) {}

  static fromConfig(config: CpaasHttpConfig): CpaasSettings {
    if (!config.apiToken || typeof config.apiToken !== "string") {
      throw new ConfigurationError(`${CPAAS_DISPLAY_NAME}: Missing or invalid apiToken.`);
    }

    const defaultFrom = normalizeDefaultFrom(config.from, CPAAS_DISPLAY_NAME);

    const host = (config.apiHost || "cpaas.zoho.com")
      .replace(/^https?:\/\//, "")
      .replace(/\/+$/, "");

    // Normalize the auth header. If the caller already included "Zoho-", use it as is.
    const token = config.apiToken.trim();
    const authHeader = token.startsWith("Zoho-") ? token : `Zoho-enczapikey ${token}`;

    return new CpaasSettings(
      `https://${host}/v1.1`,
      authHeader,
      defaultFrom,
      config.preferTemplateAlias ?? false,
    );
  }
}
