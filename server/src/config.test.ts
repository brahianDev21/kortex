// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from "vitest";
import { resolveConfig } from "./config.js";

describe("resolveConfig", () => {
  it("binds to localhost by default (SPEC §11.3)", () => {
    const cfg = resolveConfig({ NODE_ENV: "production" });
    expect(cfg.host).toBe("127.0.0.1");
    expect(cfg.exposed).toBe(false);
  });

  it("binds to the configured interface when exposure is opted into", () => {
    const cfg = resolveConfig({ KORTEX_EXPOSE: "true", KORTEX_HOST: "0.0.0.0" });
    expect(cfg.host).toBe("0.0.0.0");
    expect(cfg.exposed).toBe(true);
  });

  it("defaults exposed host to 0.0.0.0 when opting in without a host", () => {
    expect(resolveConfig({ KORTEX_EXPOSE: "true" }).host).toBe("0.0.0.0");
  });

  it("derives mode from NODE_ENV, defaulting to development", () => {
    expect(resolveConfig({ NODE_ENV: "production" }).mode).toBe("production");
    expect(resolveConfig({}).mode).toBe("development");
  });

  it("parses PORT, defaulting to 3000", () => {
    expect(resolveConfig({ PORT: "8080" }).port).toBe(8080);
    expect(resolveConfig({}).port).toBe(3000);
  });
});
