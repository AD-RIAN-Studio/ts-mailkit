import { createServer, type AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { SmtpSender } from "../../src/transports/smtp/smtp-sender.js";

interface TestSmtpServer {
  port: number;
  messages: string[];
  envelopes: Array<{ from: string; to: string[] }>;
  close: () => Promise<void>;
}

function parseAddress(line: string): string {
  const match = line.match(/<([^>]+)>/);
  return match?.[1] ?? "";
}

function startSmtpServer(): Promise<TestSmtpServer> {
  return new Promise((resolve, reject) => {
    const messages: string[] = [];
    const envelopes: Array<{ from: string; to: string[] }> = [];

    const server = createServer((socket) => {
      let buffer = "";
      let data = "";
      let inData = false;
      let authStage: "pending" | "username" | "password" | undefined;
      let currentFrom = "";
      let currentTo: string[] = [];

      const write = (line: string) => socket.write(`${line}\r\n`);

      socket.on("error", () => {
        // The client may close the socket after QUIT.
      });

      write("220 test ESMTP");

      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");

        let newlineIndex: number;
        while ((newlineIndex = buffer.indexOf("\r\n")) !== -1) {
          const line = buffer.slice(0, newlineIndex);
          buffer = buffer.slice(newlineIndex + 2);

          if (inData) {
            if (line === ".") {
              inData = false;
              messages.push(data);
              envelopes.push({ from: currentFrom, to: currentTo });
              data = "";
              currentFrom = "";
              currentTo = [];
              write("250 2.0.0 Ok: queued");
            } else {
              data += `${line.startsWith("..") ? line.slice(1) : line}\r\n`;
            }
            continue;
          }

          if (authStage === "username") {
            authStage = "password";
            write("334 UGFzc3dvcmQ6");
            continue;
          }
          if (authStage === "password") {
            authStage = undefined;
            write("235 2.7.0 Authentication successful");
            continue;
          }

          const upper = line.toUpperCase();

          if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
            write("250-test ESMTP");
            write("250 AUTH PLAIN");
          } else if (upper === "AUTH PLAIN") {
            authStage = "pending";
            write("334 ");
          } else if (authStage === "pending") {
            authStage = undefined;
            write("235 2.7.0 Authentication successful");
          } else if (upper.startsWith("AUTH PLAIN ")) {
            write("235 2.7.0 Authentication successful");
          } else if (upper.startsWith("MAIL FROM:")) {
            currentFrom = parseAddress(line);
            write("250 2.1.0 Ok");
          } else if (upper.startsWith("RCPT TO:")) {
            currentTo.push(parseAddress(line));
            write("250 2.1.5 Ok");
          } else if (upper === "DATA") {
            inData = true;
            write("354 End data with <CR><LF>.<CR><LF>");
          } else if (upper === "QUIT") {
            write("221 2.0.0 Bye");
            socket.end();
          } else if (upper === "RSET") {
            currentFrom = "";
            currentTo = [];
            write("250 2.0.0 Ok");
          } else {
            write("250 2.0.0 Ok");
          }
        }
      });
    });

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo | string | null;
      if (!address || typeof address === "string") {
        reject(new Error("Failed to resolve the test SMTP server address."));
        return;
      }

      resolve({
        port: address.port,
        messages,
        envelopes,
        close: () =>
          new Promise<void>((resolveClose, rejectClose) => {
            server.close((err) => {
              if (err) {
                rejectClose(err);
              } else {
                resolveClose();
              }
            });
          }),
      });
    });
  });
}

describe("SmtpSender SMTP integration", () => {
  let smtp: TestSmtpServer | undefined;
  let sender: SmtpSender | undefined;

  afterEach(async () => {
    sender?.close();
    await smtp?.close();
    sender = undefined;
    smtp = undefined;
  });

  it("sends a real SMTP message with an attachment", async () => {
    smtp = await startSmtpServer();
    sender = new SmtpSender({
      host: "127.0.0.1",
      port: smtp.port,
      secure: false,
      ignoreTLS: true,
      auth: { user: "user@example.com", pass: "pass" },
      from: "sender@example.com",
    });

    const result = await sender.send({
      to: { address: "recipient@example.com", name: "Recipient" },
      subject: "Integration test",
      html: "<p>Hello from SMTP</p>",
      text: "Hello from SMTP",
      attachments: [
        {
          filename: "attachment.txt",
          content: "attachment body",
          encoding: "utf8",
          mimeType: "text/plain",
        },
      ],
    });

    expect(result.success).toBe(true);
    expect(result.messageId).toBeTruthy();
    expect(smtp.envelopes).toHaveLength(1);
    expect(smtp.envelopes[0].from).toBe("sender@example.com");
    expect(smtp.envelopes[0].to).toEqual(["recipient@example.com"]);
    expect(smtp.messages[0]).toContain("Subject: Integration test");
    expect(smtp.messages[0]).toContain("attachment.txt");
    expect(smtp.messages[0]).toContain("Hello from SMTP");
  });
});
