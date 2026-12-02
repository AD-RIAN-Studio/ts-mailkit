import { describe, it, expect } from "vite-plus/test";
import {
  applyFromName,
  applyToName,
  normalizeRecipient,
  normalizeRecipients,
  parseEmailAddress,
} from "../../src/core/addressing.js";
import { parseEmailAddress as parseEmailAddressFromRoot } from "../../src/index.js";

describe("Addressing & Recipient Normalization", () => {
  describe("parseEmailAddress", () => {
    it("parses standard email string without name", () => {
      expect(parseEmailAddress("user@example.com")).toEqual({
        address: "user@example.com",
      });
      expect(parseEmailAddress("  user@example.com  ")).toEqual({
        address: "user@example.com",
      });
    });

    it("parses RFC 5322 format with name and angle brackets", () => {
      expect(parseEmailAddress("Sender Name <sender@example.com>")).toEqual({
        address: "sender@example.com",
        name: "Sender Name",
      });
    });

    it("parses quoted name format", () => {
      expect(parseEmailAddress('"Sender Name" <sender@example.com>')).toEqual({
        address: "sender@example.com",
        name: "Sender Name",
      });
      expect(parseEmailAddress("'Single Quoted' <sender@example.com>")).toEqual({
        address: "sender@example.com",
        name: "Single Quoted",
      });
    });

    it("parses angle brackets only without name", () => {
      expect(parseEmailAddress("<sender@example.com>")).toEqual({
        address: "sender@example.com",
      });
    });

    it("handles invalid or empty input safely", () => {
      expect(parseEmailAddress("")).toEqual({ address: "" });
      expect(parseEmailAddress("   ")).toEqual({ address: "" });
      expect(parseEmailAddress("not-an-email")).toEqual({ address: "not-an-email" });
    });
  });

  describe("normalizeRecipient & normalizeRecipients", () => {
    it("normalizes string recipients", () => {
      expect(normalizeRecipient("  user@example.com  ")).toEqual({
        address: "user@example.com",
      });
    });

    it("normalizes EmailAddress objects", () => {
      expect(normalizeRecipient({ address: "user@example.com", name: "User" })).toEqual({
        address: "user@example.com",
        name: "User",
      });
    });

    it("normalizes legacy/standard { email, name } objects", () => {
      expect(normalizeRecipient({ email: "user@example.com", name: "User" })).toEqual({
        address: "user@example.com",
        name: "User",
      });
    });

    it("normalizes array of recipients and filters empty addresses", () => {
      const recipients = normalizeRecipients([
        "user1@example.com",
        { address: "user2@example.com", name: "User Two" },
        { email: "user3@example.com" },
        "   ",
      ]);

      expect(recipients).toHaveLength(3);
      expect(recipients[0]).toEqual({ address: "user1@example.com" });
      expect(recipients[1]).toEqual({ address: "user2@example.com", name: "User Two" });
      expect(recipients[2]).toEqual({ address: "user3@example.com" });
    });

    it("returns empty array when recipients is undefined", () => {
      expect(normalizeRecipients(undefined)).toEqual([]);
    });
  });

  describe("applyToName", () => {
    it("adds a display name to a plain string recipient", () => {
      expect(applyToName("user@example.com", "User")).toEqual({
        address: "user@example.com",
        name: "User",
      });
    });

    it("leaves objects and unnamed recipients unchanged", () => {
      const recipient = { address: "user@example.com", name: "Existing" };
      const recipients = ["a@example.com"];

      expect(applyToName(recipient, "Ignored")).toBe(recipient);
      expect(applyToName("user@example.com")).toBe("user@example.com");
      expect(applyToName(recipients, "Ignored")).toBe(recipients);
    });
  });

  describe("applyFromName", () => {
    it("normalizes the sender and applies the override name", () => {
      expect(applyFromName({ email: "  sender@example.com " }, "Sender")).toEqual({
        address: "sender@example.com",
        name: "Sender",
      });
    });

    it("returns the original sender when no name is provided", () => {
      expect(applyFromName("sender@example.com")).toBe("sender@example.com");
      expect(applyFromName(undefined, "Sender")).toBeUndefined();
    });
  });

  describe("package root re-export", () => {
    it("exports parseEmailAddress from the root barrel", () => {
      expect(parseEmailAddressFromRoot("root@example.com")).toEqual({
        address: "root@example.com",
      });
    });
  });
});
