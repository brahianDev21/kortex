// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { loadMasterKey, type Logger } from "./masterKey.js";

const validKeyB64 = () => randomBytes(32).toString("base64");
const stubLogger = (): Logger => ({ warn: vi.fn(), error: vi.fn() });

describe("loadMasterKey", () => {
  it("returns the 32-byte key from a valid base64 KORTEX_MASTER_KEY", () => {
    const b64 = validKeyB64();
    const key = loadMasterKey({ KORTEX_MASTER_KEY: b64 }, "production", stubLogger());
    expect(key).toHaveLength(32);
    expect(key.equals(Buffer.from(b64, "base64"))).toBe(true);
  });

  it("refuses to start in production when the key is missing (SPEC §11.1)", () => {
    expect(() => loadMasterKey({}, "production", stubLogger())).toThrow(/KORTEX_MASTER_KEY/);
  });

  it("refuses a key that does not decode to 32 bytes", () => {
    const tooShort = randomBytes(16).toString("base64");
    expect(() => loadMasterKey({ KORTEX_MASTER_KEY: tooShort }, "production", stubLogger())).toThrow(
      /32/
    );
  });

  it("refuses an invalid / non-base64 key in production", () => {
    expect(() =>
      loadMasterKey({ KORTEX_MASTER_KEY: "!!!not base64!!!" }, "production", stubLogger())
    ).toThrow();
  });

  it("in development, generates an ephemeral 32-byte key and warns loudly", () => {
    const logger = stubLogger();
    const key = loadMasterKey({}, "development", logger);
    expect(key).toHaveLength(32);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(String((logger.warn as ReturnType<typeof vi.fn>).mock.calls[0]?.[0])).toMatch(
      /ephemeral|not.*durably|KORTEX_MASTER_KEY/i
    );
  });

  it("never logs the raw key material", () => {
    const logger = stubLogger();
    const b64 = validKeyB64();
    loadMasterKey({ KORTEX_MASTER_KEY: b64 }, "development", logger);
    const warnFn = logger.warn as ReturnType<typeof vi.fn>;
    for (const call of warnFn.mock.calls) {
      expect(String(call[0])).not.toContain(b64);
    }
  });
});
