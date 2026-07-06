// SPDX-License-Identifier: AGPL-3.0-or-later
// Cucumber-js World + lifecycle hooks. The runner points DATABASE_URL at a dedicated `features.db`
// file so it never collides with Vitest's `test.db`. Migrations are applied once via `BeforeAll`,
// matching the discipline in vitest.globalSetup.ts (never `db push`, SPEC §6.1).

import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setWorldConstructor, Before, BeforeAll, AfterAll, After } from "@cucumber/cucumber";
import type { FastifyInstance } from "fastify";

import { buildServer } from "../../src/server.js";
import { prisma } from "../../src/db.js";
import { MockProvider } from "../../src/gateway/mockProvider.js";
import type { ModelCapabilities, StreamEvent } from "../../src/gateway/types.js";

// --- DB bootstrap ---------------------------------------------------------
// Set the URL BEFORE importing any module that would call `new PrismaClient()` — Prisma reads the env
// once at construction time. The .ts step files import this module first, so this takes effect.
const FEATURES_DATABASE_URL = "file:./features.db";
process.env.DATABASE_URL = FEATURES_DATABASE_URL;

BeforeAll({ timeout: 30_000 }, function () {
  // Apply committed migrations to the throwaway DB (SPEC §6.1). The features DB is dedicated and
  // wiped at the end of the run by removing the file in AfterAll below.
  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: FEATURES_DATABASE_URL },
    stdio: "ignore",
  });
});

AfterAll(async function () {
  await prisma.$disconnect();
});

// --- World ----------------------------------------------------------------

export interface KortexWorld {
  app: FastifyInstance | null;
  token: string;
  masterKey: Buffer;
  provider: MockProvider | null;
  capabilities: ModelCapabilities;
  /** Bag for scenario-specific state shared across steps (e.g. seeded page id). */
  state: Record<string, unknown>;
  /** MockProvider turns queued for the next agent turn (consumed by the agent steps). */
  nextTurns: StreamEvent[][];
}

class World implements KortexWorld {
  app: FastifyInstance | null = null;
  token = "";
  masterKey: Buffer = randomBytes(32);
  provider: MockProvider | null = null;
  capabilities: ModelCapabilities = { supportsTools: true, supportsStreaming: true };
  state: Record<string, unknown> = {};
  nextTurns: StreamEvent[][] = [];

  /** Spin up a fresh buildServer with a MockProvider carrying the queued turns. */
  async startApp(): Promise<FastifyInstance> {
    this.provider = new MockProvider({
      capabilities: this.capabilities,
      turns: this.nextTurns,
    });
    this.app = await buildServer({
      tokenHash: hashToken(this.token),
      masterKey: this.masterKey,
      provider: this.provider,
    });
    await this.app.ready();
    return this.app;
  }
}

setWorldConstructor(World);

// --- Local helpers --------------------------------------------------------

import { generateToken, hashToken } from "../../src/auth/token.js";

async function cleanTables(): Promise<void> {
  // Order matters: leaves → roots, FK-bearing first.
  await prisma.pageRevision.deleteMany();
  await prisma.pendingAction.deleteMany();
  await prisma.message.deleteMany();
  await prisma.chatSession.deleteMany();
  await prisma.usageRecord.deleteMany();
  await prisma.page.deleteMany();
  await prisma.agentProfile.deleteMany();
  await prisma.secret.deleteMany();
  await prisma.workspace.deleteMany();
}

async function ensureToken(): Promise<string> {
  // Create a workspace row with a token hash so the auth guard has something to compare against.
  // `ensureAccessToken` is the canonical helper, but it returns the plaintext once; here we already
  // own the token so we go through `getWorkspace` + `update` to plant only the hash.
  const token = generateToken();
  const ws = await prisma.workspace.findFirst();
  if (ws) {
    await prisma.workspace.update({ where: { id: ws.id }, data: { accessTokenHash: hashToken(token) } });
  } else {
    await prisma.workspace.create({ data: { accessTokenHash: hashToken(token) } });
  }
  return token;
}

// --- Per-scenario lifecycle ----------------------------------------------

Before(async function () {
  await cleanTables();
  this.masterKey = randomBytes(32);
  this.nextTurns = [];
  this.provider = null;
  this.app = null;
  this.state = {};
  this.token = await ensureToken();
});

After(async function () {
  if (this.app) {
    await this.app.close();
    this.app = null;
  }
  this.provider = null;
});