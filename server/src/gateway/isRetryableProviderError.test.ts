// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure-function test for the retryable-error predicate — drives the model-fallback switch logic so
// the status matrix is asserted independently of the streaming loop. Each row tags the scenario a
// user would see ("provider outage", "rate limited", "bad key", etc.) so a future regression that
// widens or narrows the matrix is easy to spot.
import { describe, it, expect } from "vitest";
import { isRetryableProviderError } from "./modelGateway.js";
import { ProviderError } from "./openRouterProvider.js";

describe("isRetryableProviderError (gateway fallback predicate)", () => {
  // Retryable: provider outages + transient errors.
  it.each([
    ["transport failure", { message: "ECONNRESET" }, { expected: true }],
    ["idle stream stall", new ProviderError("stream stalled"), { expected: true }],
    ["DNS / unreachable host", { message: "getaddrinfo ENOTFOUND" }, { expected: true }],
    ["timeout", { message: "request timeout" }, { expected: true }],
    ["HTTP 408 Request Timeout", { message: "timeout", status: 408 }, { expected: true }],
    ["HTTP 404 model not found", { message: "model not found", status: 404 }, { expected: true }],
    ["HTTP 429 rate limited", { message: "rate limit", status: 429 }, { expected: true }],
    ["HTTP 500 server error", { message: "oops", status: 500 }, { expected: true }],
    ["HTTP 502 bad gateway", { message: "", status: 502 }, { expected: true }],
    ["HTTP 503 unavailable", { message: "", status: 503 }, { expected: true }],
    ["HTTP 504 gateway timeout", { message: "", status: 504 }, { expected: true }],
  ])("retryable: %s", (_label, err, { expected }) => {
    expect(isRetryableProviderError(err)).toBe(expected);
  });

  // NOT retryable: input failures that would recur identically on the backup.
  it.each([
    ["HTTP 400 bad request", { message: "bad", status: 400 }],
    ["HTTP 401 unauthorized (bad key)", { message: "bad key", status: 401 }],
    ["HTTP 402 payment required (no credits)", { message: "no credits", status: 402 }],
    ["HTTP 403 forbidden", { message: "forbidden", status: 403 }],
  ])("non-retryable: %s", (_label, err) => {
    expect(isRetryableProviderError(err)).toBe(false);
  });

  it("treats `status: null` as retryable (no usable status info → conservative choice)", () => {
    expect(isRetryableProviderError({ message: "weird", status: null })).toBe(true);
  });

  it("treats a non-numeric status as non-retryable", () => {
    // Defensive: a stray plugin or shim might attach `status: 'something'`. The conservative answer
    // (don't swap) is correct — better to surface the error than silently retry into a different
    // provider's quota.
    expect(isRetryableProviderError({ message: "", status: "429" })).toBe(false);
  });
});
