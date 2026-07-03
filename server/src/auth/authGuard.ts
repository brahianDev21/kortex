// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Single-user token auth (SPEC §11.3). A token is accepted from the `Authorization: Bearer <token>`
// header (REST) or the `access_token` query param (WebSocket handshake, where clients often can't set
// headers). Every route is gated; if the workspace has no token yet, nothing is authorized.
import type { FastifyRequest } from "fastify";
import { verifyToken } from "./token.js";

/** Returns the currently valid token hash, or null if the workspace has no token yet. */
export type GetTokenHash = () => string | null;

/** Pull the presented token from the Authorization header or the access_token query param. */
export function extractToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length).trim();
  const q = (req.query as Record<string, unknown> | undefined)?.["access_token"];
  return typeof q === "string" && q.length > 0 ? q : null;
}

export function isAuthorized(req: FastifyRequest, getTokenHash: GetTokenHash): boolean {
  const storedHash = getTokenHash();
  if (!storedHash) return false;
  const token = extractToken(req);
  if (!token) return false;
  return verifyToken(token, storedHash);
}
