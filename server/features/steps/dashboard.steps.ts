// SPDX-License-Identifier: AGPL-3.0-or-later
// Step definitions for dashboard.feature (SPEC §13 — Phase 1.5 dashboard, §6, §5.1). The harness
// drives the Fastify app via `app.inject` against a MockProvider-backed buildServer, so scenarios
// are CI-deterministic per §14 — no live model is ever invoked here.

import { Given, When, Then } from "@cucumber/cucumber";
import { strict as assert } from "node:assert";

import { prisma } from "../../src/db.js";
import { recordUsage } from "../../src/usageRepo.js";

// ---------------------------------------------------------------------------
// Shared "dashboard-ready" Background — the world's Before hook has already wiped all tables and
// minted `this.token`; we just need the Fastify app built so REST steps have an app to inject into.
// ---------------------------------------------------------------------------

Given("a dashboard-ready backend", async function () {
  await this.startApp();
});

// ---------------------------------------------------------------------------
// Scenario 1 — PUT /model-key (dashboard model-key rotation)
// ---------------------------------------------------------------------------

When("the operator submits a new model key to the dashboard", async function () {
  const res = await this.app!.inject({
    method: "PUT",
    url: "/model-key",
    headers: { authorization: `Bearer ${this.token}` },
    payload: { apiKey: "sk-or-NEWKEY" },
  });
  this.state.keyStatus = res.statusCode;
  this.state.keyBody = res.json();
  this.state.keyPayload = res.payload;
});

Then("the dashboard reports the model key is connected", function () {
  assert.equal(this.state.keyStatus, 200, "PUT /model-key must succeed");
  const body = this.state.keyBody as { hasModelKey: boolean };
  assert.equal(body.hasModelKey, true, "onboarding status must report hasModelKey=true");
});

Then("the submitted key is not echoed back", function () {
  const payload = String(this.state.keyPayload ?? "");
  assert.ok(
    !payload.includes("sk-or-NEWKEY"),
    `response payload must NOT contain the plaintext apiKey, got: ${payload}`
  );
});

// ---------------------------------------------------------------------------
// Scenario 2 — GET /usage (no range → all-time summary across models/agents)
// ---------------------------------------------------------------------------

Given("two agent turns have been recorded on different models", async function () {
  await recordUsage({
    model: "anthropic/claude-sonnet-5",
    agentProfileId: "master",
    tokensIn: 100,
    tokensOut: 50,
    costUsd: 0.01,
  });
  await recordUsage({
    model: "openai/gpt-4o",
    agentProfileId: "master",
    tokensIn: 200,
    tokensOut: 80,
    costUsd: 0.02,
  });
});

When("the operator opens the usage dashboard", async function () {
  const res = await this.app!.inject({
    method: "GET",
    url: "/usage",
    headers: { authorization: `Bearer ${this.token}` },
  });
  this.state.usageStatus = res.statusCode;
  this.state.usage = res.json();
});

Then("the usage totals reflect both recorded turns", function () {
  assert.equal(this.state.usageStatus, 200, "GET /usage must succeed");
  const usage = this.state.usage as { totals: { turns: number; tokensIn: number; tokensOut: number; costUsd: number } };
  assert.equal(usage.totals.turns, 2, "totals.turns must reflect both recorded turns");
  assert.equal(usage.totals.tokensIn, 300, "totals.tokensIn must sum both turns");
  assert.equal(usage.totals.tokensOut, 130, "totals.tokensOut must sum both turns");
  assert.ok(Math.abs(usage.totals.costUsd - 0.03) < 1e-9, "totals.costUsd must sum both turns");
});

Then("the per-model breakdown lists both models", function () {
  const usage = this.state.usage as { byModel: Array<{ model: string }> };
  const models = usage.byModel.map((row) => row.model);
  assert.ok(models.includes("anthropic/claude-sonnet-5"), "byModel must list claude-sonnet-5");
  assert.ok(models.includes("openai/gpt-4o"), "byModel must list gpt-4o");
});

Then("the per-agent breakdown includes the master agent", function () {
  const usage = this.state.usage as { byAgent: Array<{ agentProfileId: string; label: string }> };
  const masterRow = usage.byAgent.find((row) => row.agentProfileId === "master");
  assert.ok(masterRow, "byAgent must include the master agent row");
  assert.equal(masterRow!.label, "master agent", "master agent row must be labeled 'master agent'");
});

// ---------------------------------------------------------------------------
// Scenario 3 — GET /usage?range=7d narrows to the recent turn only
// ---------------------------------------------------------------------------

Given("one turn was recorded eight days ago and one was recorded today", async function () {
  // Old row: directly inserted with a backdated createdAt so it falls outside the 7d window.
  await prisma.usageRecord.create({
    data: {
      model: "anthropic/claude-sonnet-5",
      agentProfileId: "master",
      tokensIn: 10,
      tokensOut: 5,
      costUsd: 0.001,
      createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
    },
  });
  // Recent row: recordUsage stamps createdAt = now.
  await recordUsage({
    model: "openai/gpt-4o",
    agentProfileId: "master",
    tokensIn: 20,
    tokensOut: 10,
    costUsd: 0.002,
  });
});

When("the operator views the last 7 days on the dashboard", async function () {
  const res = await this.app!.inject({
    method: "GET",
    url: "/usage?range=7d",
    headers: { authorization: `Bearer ${this.token}` },
  });
  this.state.usage7dStatus = res.statusCode;
  this.state.usage7d = res.json();
});

Then("only the recent turn is included in the summary", function () {
  assert.equal(this.state.usage7dStatus, 200, "GET /usage?range=7d must succeed");
  const usage = this.state.usage7d as { totals: { turns: number }; byDay: unknown[] };
  assert.equal(usage.totals.turns, 1, "7d window must include only the recent turn");
  assert.equal(usage.byDay.length, 1, "byDay must contain exactly one entry for the recent turn");
});