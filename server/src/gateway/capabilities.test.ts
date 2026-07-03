// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from "vitest";
import { resolveCapabilities } from "./capabilities.js";

describe("resolveCapabilities", () => {
  it("defaults an unknown model to tool- and streaming-capable", () => {
    expect(resolveCapabilities("some/new-model")).toMatchObject({
      supportsTools: true,
      supportsStreaming: true,
    });
  });
});
