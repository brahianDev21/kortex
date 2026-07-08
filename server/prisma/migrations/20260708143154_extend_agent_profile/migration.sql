-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AgentProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "systemPrompt" TEXT,
    "allowedTools" TEXT NOT NULL DEFAULT '[]',
    "model" TEXT,
    "role" TEXT,
    "rules" TEXT,
    "skills" TEXT NOT NULL DEFAULT '[]',
    "context" TEXT,
    "temperature" REAL,
    "isMaster" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_AgentProfile" ("allowedTools", "createdAt", "id", "model", "name", "systemPrompt", "updatedAt") SELECT "allowedTools", "createdAt", "id", "model", "name", "systemPrompt", "updatedAt" FROM "AgentProfile";
DROP TABLE "AgentProfile";
ALTER TABLE "new_AgentProfile" RENAME TO "AgentProfile";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
