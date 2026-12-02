import { afterEach, describe, expect, it, vi } from "vite-plus/test";

afterEach(() => {
  vi.doUnmock("nodemailer");
  vi.resetModules();
});

describe("createNodemailerTransporter", () => {
  it("throws an actionable configuration error when nodemailer cannot be loaded", async () => {
    vi.doMock("nodemailer", () => {
      throw new Error("Cannot find module 'nodemailer'");
    });

    const { createNodemailerTransporter } =
      await import("../../src/transports/smtp/nodemailer-transporter.js");

    await expect(createNodemailerTransporter({ host: "smtp.example.com" })).rejects.toMatchObject({
      name: "ConfigurationError",
      message: expect.stringContaining("pnpm add nodemailer"),
    });
  });

  it("uses the named createTransport export when available", async () => {
    const fake = { sendMail: vi.fn(), verify: vi.fn(), close: vi.fn() };
    const createTransport = vi.fn(() => fake);
    vi.doMock("nodemailer", () => ({ createTransport }));

    const { createNodemailerTransporter } =
      await import("../../src/transports/smtp/nodemailer-transporter.js");

    await expect(createNodemailerTransporter({ host: "smtp.example.com" })).resolves.toBe(fake);
    expect(createTransport).toHaveBeenCalledWith({ host: "smtp.example.com" });
  });

  it("falls back to the default createTransport export", async () => {
    const fake = { sendMail: vi.fn(), verify: vi.fn(), close: vi.fn() };
    const createTransport = vi.fn(() => fake);
    vi.doMock("nodemailer", () => ({ default: { createTransport } }));

    const { createNodemailerTransporter } =
      await import("../../src/transports/smtp/nodemailer-transporter.js");

    await expect(createNodemailerTransporter({ host: "smtp.example.com" })).resolves.toBe(fake);
    expect(createTransport).toHaveBeenCalledWith({ host: "smtp.example.com" });
  });

  it("rejects a nodemailer module without createTransport", async () => {
    vi.doMock("nodemailer", () => ({}));

    const { createNodemailerTransporter } =
      await import("../../src/transports/smtp/nodemailer-transporter.js");

    await expect(createNodemailerTransporter({ host: "smtp.example.com" })).rejects.toThrow(
      /does not expose createTransport/,
    );
  });

  it("rejects an invalid transporter returned by createTransport", async () => {
    vi.doMock("nodemailer", () => ({ createTransport: () => ({}) }));

    const { createNodemailerTransporter } =
      await import("../../src/transports/smtp/nodemailer-transporter.js");

    await expect(createNodemailerTransporter({ host: "smtp.example.com" })).rejects.toThrow(
      /did not return a valid transporter/,
    );
  });
});
