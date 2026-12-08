// Unit suite for the ticket dialog's URL check.

import { describe, expect, test } from "bun:test";
import { validateTicket } from "./tickets.js";

describe("validateTicket", () => {
  test("keeps https and http URLs, trimmed", () => {
    expect(validateTicket("  https://linear.app/acme/issue/ENG-123/fix-it \n")).toEqual({ url: "https://linear.app/acme/issue/ENG-123/fix-it" });
    expect(validateTicket("https://github.com/acme/api/issues/42")).toEqual({ url: "https://github.com/acme/api/issues/42" });
    expect(validateTicket("http://tracker.lan/T-7")).toEqual({ url: "http://tracker.lan/T-7" });
  });

  test("empty or blank text removes the ticket", () => {
    expect(validateTicket("")).toEqual({ url: "" });
    expect(validateTicket("   ")).toEqual({ url: "" });
  });

  test("rejects text that is not a URL", () => {
    expect(validateTicket("linear.app/acme/issue/ENG-123")).toEqual({ error: "Not a URL: start it with https://" });
    expect(validateTicket("ENG-123")).toEqual({ error: "Not a URL: start it with https://" });
  });

  test("rejects other schemes", () => {
    expect(validateTicket("ftp://files.lan/x")).toEqual({ error: "Only http and https links are supported" });
    expect(validateTicket("javascript:alert(1)")).toEqual({ error: "Only http and https links are supported" });
  });
});
