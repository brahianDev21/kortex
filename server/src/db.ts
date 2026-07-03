// SPDX-License-Identifier: AGPL-3.0-or-later
// Singleton PrismaClient. Import `prisma` everywhere rather than constructing new clients.
import { PrismaClient } from "@prisma/client";

export const prisma = new PrismaClient();
