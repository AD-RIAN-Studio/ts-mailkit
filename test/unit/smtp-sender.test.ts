import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ConfigurationError, TransportError } from "../../src/core/errors.js";
import type { SmtpConfig } from "../../src/transports/smtp/types.js";
import type {
  SmtpMailMessage,
  SmtpSendInfo,
  SmtpTransporter,
} from "../../src/transports/smtp/nodemailer-transporter.js";
import { SmtpSender } from "../../src/transports/smtp/smtp-sender.js";

const mocks = vi.hoisted(() => ({
  createNodemailerTransporter: vi.fn(),
}));

vi.mock("../../src/transports/smtp/nodemailer-transporter.js", () => ({
  createNodemailerTransporter: mocks.createNodemailerTransporter,
}));

class FakeTransporter implements SmtpTransporter {
  sent: SmtpMailMessage[] = [];
  info: SmtpSendInfo = { messageId: "smtp-1", response: "250 OK" };
  error?: unknown;
  verifyError?: unknown;
  closed = false;

  sendMail = vi.fn(async (message: SmtpMailMessage): Promise<SmtpSendInfo> => {
    if (this.error) {
      throw this.error;
    }
    this.sent.push(message);
    return this.info;
  });

  verify = vi.fn(async (): Promise<boolean> => {
    if (this.verifyError) {
      throw this.verifyError;
    }
    return true;
  });

  close = vi.fn((): void => {
    this.closed = true;
  });
}

const baseConfig: SmtpConfig = {
  from: "default@example.com",
  host: "smtp.example.com",
};

function setup(overrides: Partial<SmtpConfig> = {}) {
  const fake = new FakeTransporter();
  mocks.createNodemailerTransporter.mockResolvedValueOnce(fake);
  const sender = new SmtpSender({ ...baseConfig, ...overrides });
  return { sender, fake };
}

beforeEach(() => {
  mocks.createNodemailerTransporter.mockReset();
});

describe("SmtpSender", () => {
  describe("configuration", () => {
    it("requires a configuration object, from address, host, valid port, and valid auth", () => {
      expect(() => new SmtpSender(undefined as unknown as SmtpConfig)).toThrow(ConfigurationError);
      expect(() => new SmtpSender({ host: "smtp.example.com" } as SmtpConfig)).toThrow(
        ConfigurationError,
      );
      expect(() => new SmtpSender({ from: "", host: "smtp.example.com" })).toThrow(
        ConfigurationError,
      );
      expect(() => new SmtpSender({ from: "from@example.com", host: "   " })).toThrow(
        ConfigurationError,
      );
      expect(
        () => new SmtpSender({ from: "from@example.com", host: "smtp.example.com", port: 0 }),
      ).toThrow(ConfigurationError);
      expect(
        () => new SmtpSender({ from: "from@example.com", host: "smtp.example.com", port: 70000 }),
      ).toThrow(ConfigurationError);
      expect(
        () =>
          new SmtpSender({
            from: "from@example.com",
            host: "smtp.example.com",
            auth: { user: "", pass: "" },
          }),
      ).toThrow(ConfigurationError);
      expect(
        () =>
          new SmtpSender({
            from: "from@example.com",
            host: "smtp.example.com",
            auth: {
              type: "OAuth2",
              user: "user@example.com",
              clientId: "",
              clientSecret: "secret",
              refreshToken: "refresh",
            },
          }),
      ).toThrow(ConfigurationError);
    });

    it("accepts valid OAuth2 authentication", () => {
      expect(
        () =>
          new SmtpSender({
            from: "from@example.com",
            host: "smtp.example.com",
            auth: {
              type: "OAuth2",
              user: "user@example.com",
              clientId: "client",
              clientSecret: "secret",
              refreshToken: "refresh",
            },
          }),
      ).not.toThrow();
    });

    it("defaults to STARTTLS on port 587", async () => {
      const { sender } = setup();
      await sender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" });

      expect(mocks.createNodemailerTransporter).toHaveBeenCalledWith({
        host: "smtp.example.com",
        port: 587,
        secure: false,
      });
    });

    it("infers implicit TLS from port 465", async () => {
      const { sender } = setup({ port: 465 });
      await sender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" });

      expect(mocks.createNodemailerTransporter).toHaveBeenCalledWith({
        host: "smtp.example.com",
        port: 465,
        secure: true,
      });
    });

    it("defaults to port 465 when secure is true and preserves explicit secure false", async () => {
      const secureSender = setup({ secure: true }).sender;
      await secureSender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" });
      expect(mocks.createNodemailerTransporter).toHaveBeenNthCalledWith(1, {
        host: "smtp.example.com",
        port: 465,
        secure: true,
      });

      const plainSender = setup({ secure: false, port: 465 }).sender;
      await plainSender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" });
      expect(mocks.createNodemailerTransporter).toHaveBeenNthCalledWith(2, {
        host: "smtp.example.com",
        port: 465,
        secure: false,
      });
    });

    it("forwards all supported transport options", async () => {
      const dkim = { domainName: "example.com", keySelector: "selector", privateKey: "key" };
      const { sender } = setup({
        auth: { user: "user", pass: "pass" },
        tls: { rejectUnauthorized: false, minVersion: "TLSv1.2" },
        ignoreTLS: true,
        requireTLS: true,
        name: "mail.example.com",
        localAddress: "127.0.0.1",
        connectionTimeout: 1000,
        greetingTimeout: 2000,
        socketTimeout: 3000,
        dnsTimeout: 4000,
        pool: true,
        maxConnections: 5,
        maxMessages: 6,
        dkim,
        logger: false,
        debug: true,
      });

      await sender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" });

      expect(mocks.createNodemailerTransporter).toHaveBeenCalledWith({
        host: "smtp.example.com",
        port: 587,
        secure: false,
        auth: { user: "user", pass: "pass" },
        tls: { rejectUnauthorized: false, minVersion: "TLSv1.2" },
        ignoreTLS: true,
        requireTLS: true,
        name: "mail.example.com",
        localAddress: "127.0.0.1",
        connectionTimeout: 1000,
        greetingTimeout: 2000,
        socketTimeout: 3000,
        dnsTimeout: 4000,
        pool: true,
        maxConnections: 5,
        maxMessages: 6,
        dkim,
        logger: false,
        debug: true,
      });
    });
  });

  describe("message mapping", () => {
    it("normalizes recipients and maps headers, text, and explicit envelopes", async () => {
      const { sender, fake } = setup();

      await sender.send({
        from: { email: "override@example.com", name: "Override" },
        to: [
          "to1@example.com",
          { address: "to2@example.com", name: "To Two" },
          { email: "to3@example.com", name: "To Three" },
        ],
        cc: "cc@example.com",
        bcc: [{ address: "bcc@example.com", name: "Bcc" }],
        replyTo: "reply@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
        headers: { "X-Custom": "value" },
      });

      expect(fake.sent).toHaveLength(1);
      const message = fake.sent[0];

      expect(message.from).toEqual({ address: "override@example.com", name: "Override" });
      expect(message.to).toEqual([
        { address: "to1@example.com" },
        { address: "to2@example.com", name: "To Two" },
        { address: "to3@example.com", name: "To Three" },
      ]);
      expect(message.cc).toEqual([{ address: "cc@example.com" }]);
      expect(message.bcc).toEqual([{ address: "bcc@example.com", name: "Bcc" }]);
      expect(message.replyTo).toEqual([{ address: "reply@example.com" }]);
      expect(message.subject).toBe("Hello");
      expect(message.html).toBe("<p>Hello</p>");
      expect(message.text).toBe("Hello");
      expect(message.headers).toEqual({ "X-Custom": "value" });
      expect(message.envelope).toEqual({
        from: "override@example.com",
        to: [
          "to1@example.com",
          "to2@example.com",
          "to3@example.com",
          "cc@example.com",
          "bcc@example.com",
        ],
      });
    });

    it("uses the configured default from address", async () => {
      const { sender, fake } = setup({
        from: { address: "sender@example.com", name: "Sender" },
      });

      await sender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" });

      expect(fake.sent[0].from).toEqual({ address: "sender@example.com", name: "Sender" });
      expect(fake.sent[0].envelope.from).toBe("sender@example.com");
    });

    it("maps attachments with encoding, content types, and CID", async () => {
      const { sender, fake } = setup();
      const binary = new Uint8Array([1, 2, 3]);

      await sender.send({
        to: "to@example.com",
        subject: "Attachments",
        html: "<p>Files</p>",
        attachments: [
          {
            filename: "plain.txt",
            content: "hello",
            mimeType: "text/plain",
            encoding: "utf8",
          },
          {
            filename: "data.bin",
            content: "AAEC",
            encoding: "base64",
            contentType: "application/octet-stream",
            cid: "cid-1",
          },
          {
            filename: "raw.bin",
            content: binary,
          },
        ],
      });

      const attachments = fake.sent[0].attachments;
      expect(attachments).toHaveLength(3);
      expect(attachments?.[0]).toEqual({
        filename: "plain.txt",
        content: "hello",
        contentType: "text/plain",
      });
      expect(attachments?.[1]).toEqual({
        filename: "data.bin",
        content: "AAEC",
        contentType: "application/octet-stream",
        cid: "cid-1",
        encoding: "base64",
      });
      expect(attachments?.[2].filename).toBe("raw.bin");
      expect(attachments?.[2].contentType).toBe("application/octet-stream");
      expect(attachments?.[2].content).toEqual(binary);
      expect(attachments?.[2].encoding).toBeUndefined();
    });
  });

  describe("results and errors", () => {
    it("returns the nodemailer message id and raw response", async () => {
      const { sender, fake } = setup();
      fake.info = {
        messageId: "msg-123",
        response: "250 OK",
        accepted: ["to@example.com"],
      };

      const result = await sender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" });

      expect(result).toEqual({
        success: true,
        messageId: "msg-123",
        rawResponse: fake.info,
      });
    });

    it("wraps SMTP errors in TransportError", async () => {
      const { sender, fake } = setup();
      const smtpFailure = {
        message: "Mailbox not found",
        responseCode: 550,
        response: "550 5.1.1 User unknown",
      };
      fake.error = smtpFailure;

      let caught: unknown;
      try {
        await sender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(TransportError);
      expect(caught).toMatchObject({
        name: "TransportError",
        transportName: "smtp",
        statusCode: 550,
        responseBody: "550 5.1.1 User unknown",
        rawResponse: smtpFailure,
        cause: smtpFailure,
      });
      expect((caught as Error).message).toContain(
        "SmtpSender: Failed to send email - Mailbox not found",
      );
    });
  });

  describe("bulk sending", () => {
    it("sends one private message per recipient with cc/bcc only on the first", async () => {
      const { sender, fake } = setup();

      const result = await sender.sendBulk({
        to: ["one@example.com", { address: "two@example.com", name: "Two" }, "three@example.com"],
        cc: "cc@example.com",
        bcc: "bcc@example.com",
        subject: "Bulk",
        html: "<p>Bulk</p>",
        text: "Bulk",
      });

      expect(fake.sent).toHaveLength(3);
      expect(fake.sent.map((message) => message.to.map((recipient) => recipient.address))).toEqual([
        ["one@example.com"],
        ["two@example.com"],
        ["three@example.com"],
      ]);
      expect(fake.sent[0].cc).toEqual([{ address: "cc@example.com" }]);
      expect(fake.sent[1].cc).toBeUndefined();
      expect(fake.sent[2].cc).toBeUndefined();
      expect(fake.sent[0].bcc).toEqual([{ address: "bcc@example.com" }]);
      expect(fake.sent[1].bcc).toBeUndefined();
      expect(fake.sent[2].bcc).toBeUndefined();
      expect(fake.sent[0].envelope.to).toEqual([
        "one@example.com",
        "cc@example.com",
        "bcc@example.com",
      ]);
      expect(fake.sent[1].envelope.to).toEqual(["two@example.com"]);
      expect(fake.sent[2].envelope.to).toEqual(["three@example.com"]);
      expect(result.messageId).toBe("smtp-1");
      expect(result.rawResponse).toEqual([fake.info, fake.info, fake.info]);
    });

    it("returns a single raw response for a single recipient", async () => {
      const { sender, fake } = setup();

      const result = await sender.sendBulk({
        to: "one@example.com",
        subject: "Bulk",
        html: "<p>Bulk</p>",
      });

      expect(fake.sent).toHaveLength(1);
      expect(result.rawResponse).toBe(fake.info);
    });

    it("maps bounceAddress to envelope.from while keeping the From header", async () => {
      const { sender, fake } = setup();

      await sender.sendBulk({
        to: ["one@example.com", "two@example.com"],
        bounceAddress: "bounces@example.com",
        subject: "Bulk",
        html: "<p>Bulk</p>",
      });

      expect(fake.sent[0].envelope.from).toBe("bounces@example.com");
      expect(fake.sent[1].envelope.from).toBe("bounces@example.com");
      expect(fake.sent[0].from).toEqual({ address: "default@example.com" });
    });

    it("rejects an empty recipient list before loading nodemailer", async () => {
      const { sender } = setup();

      await expect(
        sender.sendBulk({ to: [], subject: "Bulk", html: "<p>Bulk</p>" }),
      ).rejects.toBeInstanceOf(TransportError);
      expect(mocks.createNodemailerTransporter).not.toHaveBeenCalled();
    });

    it("fails fast with the recipient index and address", async () => {
      const { sender, fake } = setup();
      let calls = 0;
      fake.sendMail.mockImplementation(async (message: SmtpMailMessage) => {
        calls++;
        if (calls === 2) {
          throw {
            message: "Rejected",
            responseCode: 550,
            response: "550 5.1.1 User unknown",
          };
        }
        fake.sent.push(message);
        return fake.info;
      });

      await expect(
        sender.sendBulk({
          to: ["one@example.com", "two@example.com", "three@example.com"],
          subject: "Bulk",
          html: "<p>Bulk</p>",
        }),
      ).rejects.toMatchObject({
        message: expect.stringContaining(
          "Batch send failed for recipient 2 of 3 (two@example.com)",
        ),
        statusCode: 550,
        responseBody: "550 5.1.1 User unknown",
      });

      expect(fake.sent).toHaveLength(1);
    });
  });

  describe("lifecycle", () => {
    it("loads nodemailer lazily and caches the transporter", async () => {
      const { sender, fake } = setup();

      expect(mocks.createNodemailerTransporter).not.toHaveBeenCalled();

      await sender.send({ to: "one@example.com", subject: "Hi", html: "<p>Hi</p>" });
      await sender.send({ to: "two@example.com", subject: "Hi", html: "<p>Hi</p>" });

      expect(mocks.createNodemailerTransporter).toHaveBeenCalledTimes(1);
      expect(fake.sent).toHaveLength(2);
    });

    it("verifies the connection and wraps verification errors", async () => {
      const { sender, fake } = setup();

      await expect(sender.verify()).resolves.toBe(true);
      expect(fake.verify).toHaveBeenCalledTimes(1);

      fake.verifyError = {
        message: "Authentication failed",
        responseCode: 535,
        response: "535 5.7.8 Authentication credentials invalid",
      };

      await expect(sender.verify()).rejects.toMatchObject({
        name: "TransportError",
        transportName: "smtp",
        statusCode: 535,
        responseBody: "535 5.7.8 Authentication credentials invalid",
      });
    });

    it("closes the transporter and recreates it on the next send", async () => {
      const first = new FakeTransporter();
      const second = new FakeTransporter();
      mocks.createNodemailerTransporter.mockResolvedValueOnce(first).mockResolvedValueOnce(second);

      const sender = new SmtpSender(baseConfig);

      sender.close();
      expect(mocks.createNodemailerTransporter).not.toHaveBeenCalled();

      await sender.send({ to: "one@example.com", subject: "Hi", html: "<p>Hi</p>" });
      sender.close();
      expect(first.close).toHaveBeenCalledTimes(1);

      await sender.send({ to: "two@example.com", subject: "Hi", html: "<p>Hi</p>" });
      expect(mocks.createNodemailerTransporter).toHaveBeenCalledTimes(2);
      expect(second.sent).toHaveLength(1);
    });

    it("surfaces loader configuration errors and allows a retry", async () => {
      mocks.createNodemailerTransporter.mockRejectedValueOnce(
        new ConfigurationError(
          'SmtpSender: The optional "nodemailer" package is required. Install it with "pnpm add nodemailer".',
        ),
      );

      const sender = new SmtpSender(baseConfig);

      await expect(
        sender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" }),
      ).rejects.toBeInstanceOf(ConfigurationError);

      const fake = new FakeTransporter();
      mocks.createNodemailerTransporter.mockResolvedValueOnce(fake);

      await expect(
        sender.send({ to: "to@example.com", subject: "Hi", html: "<p>Hi</p>" }),
      ).resolves.toMatchObject({ success: true });
      expect(mocks.createNodemailerTransporter).toHaveBeenCalledTimes(2);
    });
  });
});
