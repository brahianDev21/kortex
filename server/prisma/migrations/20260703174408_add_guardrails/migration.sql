-- AlterTable
ALTER TABLE "Message" ADD COLUMN "toolCalls" TEXT;

-- CreateTable
CREATE TABLE "PendingAction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT,
    "tool" TEXT NOT NULL,
    "args" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" DATETIME
);
