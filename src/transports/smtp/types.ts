import type { Recipient } from "../../core/types.js";

/**
 * Plain username/password SMTP authentication.
 */
export interface SmtpPasswordAuth {
  /**
   * SMTP username. Many providers require the full email address.
   */
  user: string;
  /**
   * Password or provider-specific app password.
   */
  pass: string;
}

/**
 * OAuth2 SMTP authentication (for example Gmail or Microsoft XOAUTH2).
 */
export interface SmtpOAuth2Auth {
  type: "OAuth2";
  /**
   * Email address of the authenticated account.
   */
  user: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /**
   * Optional current access token when it is already known.
   */
  accessToken?: string;
  /**
   * Access-token expiry as a Unix timestamp in milliseconds.
   */
  expires?: number;
}

export type SmtpAuth = SmtpPasswordAuth | SmtpOAuth2Auth;

/**
 * TLS options forwarded to the underlying nodemailer transport.
 */
export interface SmtpTlsOptions {
  /**
   * Whether to reject certificates that fail verification.
   * Defaults to true. Only disable for local/test servers with self-signed certificates.
   */
  rejectUnauthorized?: boolean;
  /**
   * Server name used for SNI and certificate verification.
   */
  servername?: string;
  /**
   * Minimum TLS version to allow.
   */
  minVersion?: "TLSv1" | "TLSv1.1" | "TLSv1.2" | "TLSv1.3";
  /**
   * Trusted CA certificate(s).
   */
  ca?: string | Uint8Array | Array<string | Uint8Array>;
  /**
   * Client certificate.
   */
  cert?: string | Uint8Array;
  /**
   * Client private key.
   */
  key?: string | Uint8Array;
  /**
   * Passphrase for an encrypted client private key.
   */
  passphrase?: string;
}

/**
 * DKIM signing options forwarded to nodemailer.
 */
export interface SmtpDkimOptions {
  domainName: string;
  keySelector: string;
  privateKey: string | Uint8Array;
  /**
   * Directory used by nodemailer to cache prepared DKIM keys.
   * Set to false to disable caching.
   */
  cacheDir?: string | false;
  /**
   * Cache threshold in seconds. The spelling matches nodemailer's option name.
   */
  cacheTreshold?: number;
}

/**
 * Bunyan-compatible logger accepted by nodemailer.
 */
export interface SmtpLogger {
  level?: string;
  trace?: (message: string, ...args: unknown[]) => void;
  debug?: (message: string, ...args: unknown[]) => void;
  info?: (message: string, ...args: unknown[]) => void;
  warn?: (message: string, ...args: unknown[]) => void;
  error?: (message: string, ...args: unknown[]) => void;
  fatal?: (message: string, ...args: unknown[]) => void;
}

/**
 * Configuration for the SMTP transport.
 */
export interface SmtpConfig {
  /**
   * Default sender used when a send call does not provide `from`.
   */
  from: Recipient;
  /**
   * SMTP server hostname or IP address.
   */
  host: string;
  /**
   * SMTP server port.
   * Defaults to 465 when `secure` is true, otherwise 587.
   */
  port?: number;
  /**
   * Whether to connect over implicit TLS.
   * Defaults to true when `port` is 465, otherwise false (STARTTLS when available).
   */
  secure?: boolean;
  /**
   * SMTP authentication credentials.
   */
  auth?: SmtpAuth;
  /**
   * TLS options forwarded to nodemailer.
   */
  tls?: SmtpTlsOptions;
  /**
   * If true, do not use STARTTLS even when the server advertises it.
   */
  ignoreTLS?: boolean;
  /**
   * If true, require a successful STARTTLS upgrade before sending credentials.
   */
  requireTLS?: boolean;
  /**
   * Hostname reported in the SMTP EHLO command.
   */
  name?: string;
  /**
   * Local network interface to bind the outgoing connection to.
   */
  localAddress?: string;
  /**
   * Connection timeout in milliseconds.
   */
  connectionTimeout?: number;
  /**
   * Greeting timeout in milliseconds.
   */
  greetingTimeout?: number;
  /**
   * Socket inactivity timeout in milliseconds.
   */
  socketTimeout?: number;
  /**
   * DNS resolution timeout in milliseconds.
   */
  dnsTimeout?: number;
  /**
   * Reuse SMTP connections instead of opening one per message.
   */
  pool?: boolean;
  /**
   * Maximum simultaneous connections when `pool` is enabled.
   */
  maxConnections?: number;
  /**
   * Maximum messages sent per pooled connection before it is recycled.
   */
  maxMessages?: number;
  /**
   * DKIM signing configuration.
   */
  dkim?: SmtpDkimOptions | SmtpDkimOptions[];
  /**
   * Enable nodemailer's debug logger, or provide a compatible logger.
   */
  logger?: boolean | SmtpLogger;
  /**
   * Include SMTP protocol traffic in the debug output.
   */
  debug?: boolean;
}
