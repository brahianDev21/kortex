// SPDX-License-Identifier: AGPL-3.0-or-later
// Integration test for the masked secrets API (SPEC §11.1/§11.2) — plaintext never reaches a client.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { buildServer } from "./server.js";
import { generateToken, hashToken } from "./auth/token.js";
import { prisma } from "./db.js";

const VALID = generateToken();
const MASTER_KEY = randomBytes(32);
const OPENROUTER_KEY = "sk-or-v1-secret-value-abcd";
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer({ tokenHash: hashToken(VALID), masterKey: MASTER_KEY });
  await app.ready();
});
beforeEach(async () => {
  await prisma.secret.deleteMany();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const auth = { authorization: `Bearer ${VALID}` };

describe("secrets API", () => {
  it("POST /secrets stores a secret and returns only a masked value", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/secrets",
      headers: auth,
      payload: { name: "openrouter", value: OPENROUTER_KEY },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.name).toBe("openrouter");
    expect(body.masked).toBeTruthy();
    expect(res.payload).not.toContain(OPENROUTER_KEY);
  });

  it("GET /secrets returns masked entries, never the plaintext", async () => {
    await app.inject({
      method: "POST",
      url: "/secrets",
      headers: auth,
      payload: { name: "openrouter", value: OPENROUTER_KEY },
    });
    const res = await app.inject({ method: "GET", url: "/secrets", headers: auth });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.secrets).toHaveLength(1);
    expect(body.secrets[0].name).toBe("openrouter");
    expect(res.payload).not.toContain(OPENROUTER_KEY);
  });

  it("rejects POST /secrets without a valid token", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/secrets",
      payload: { name: "openrouter", value: OPENROUTER_KEY },
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.secret.count()).toBe(0);
  });
});
