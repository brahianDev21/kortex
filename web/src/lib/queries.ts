// SPDX-License-Identifier: AGPL-3.0-or-later
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  type ImportCommitPayload,
  type ImportPreviewPayload,
  type ImportRequest,
  type TaskInput,
  type TaskListParams,
  type UsageRange,
} from "./api";

/** The four themes are static for a given backend build — fetch once and keep. */
export function usePalettes() {
  return useQuery({ queryKey: ["palettes"], queryFn: api.palettes, staleTime: Infinity });
}

/** The workspace page tree (SPEC §8.3). */
export function useTree() {
  return useQuery({ queryKey: ["tree"], queryFn: api.tree });
}

/** Refresh the tree after a create/rename/move/delete/restore. */
export function useInvalidateTree() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["tree"] });
}

/** Aggregated usage + spend powering the dashboard (SPEC §8). The `range` is part of the key so
 *  switching the segmented control re-fetches and caches each window separately. */
export function useUsage(range: UsageRange = "all") {
  return useQuery({ queryKey: ["usage", range], queryFn: () => api.usage(range) });
}

/**
 * Change the workspace's default model. Invalidates both the onboarding status (so the sidebar's
 * model tag updates everywhere) and the usage query (so a newly-chosen model starts contributing to
 * the breakdown the next turn). `invalidateQueries({ queryKey: ["usage"] })` is a prefix match, so
 * it covers every cached range window (`["usage","7d"]`, `["usage","30d"]`, `["usage","all"]`).
 */
export function useSetDefaultModel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (defaultModel: string) => api.setDefaultModel(defaultModel),
    onSuccess: (status) => {
      queryClient.setQueryData(["status"], status);
      void queryClient.invalidateQueries({ queryKey: ["status"] });
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
    },
  });
}

/**
 * Change the workspace's fallback model. Pass `null` to CLEAR it (the server treats the explicit
 * null as "set to null", distinct from omitting the key). Same invalidation pattern as the default
 * model — usage aggregates reflect the model that actually ran, so swapping the fallback doesn't
 * touch spend, but keep the cached `status` honest for everywhere else.
 */
export function useSetFallbackModel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fallbackModel: string | null) => api.setFallbackModel(fallbackModel),
    onSuccess: (status) => {
      queryClient.setQueryData(["status"], status);
      void queryClient.invalidateQueries({ queryKey: ["status"] });
    },
  });
}

/**
 * Rotate/replace the OpenRouter API key from the dashboard. Same invalidation pattern as
 * `useSetDefaultModel` — the status query holds `hasModelKey`, and a fresh key changes nothing about
 * usage totals but invalidating it keeps the cached data honest.
 */
export function useSetModelKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (apiKey: string) => api.setModelKey(apiKey),
    onSuccess: (status) => {
      queryClient.setQueryData(["status"], status);
      void queryClient.invalidateQueries({ queryKey: ["status"] });
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
    },
  });
}

// --- Agent profiles (SPEC §7, §8.4) ----------------------------------------

/** The orchestrator's known tool catalogue — used by the AgentManager checkbox list. */
export function useAgentTools() {
  return useQuery({ queryKey: ["agent-tools"], queryFn: api.agentTools, staleTime: Infinity });
}

/** All agent profiles in the workspace, ordered as the backend returns them. */
export function useAgents() {
  return useQuery({ queryKey: ["agents"], queryFn: api.agents });
}

/** Create a new agent profile. Invalidates the list so the new row appears immediately. */
export function useCreateAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.createAgent,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
  });
}

/** Patch an existing agent profile. Invalidates both the list and any single-agent queries. */
export function useUpdateAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof api.updateAgent>[1] }) =>
      api.updateAgent(id, patch),
    onSuccess: (agent) => {
      queryClient.setQueryData(["agent", agent.id], agent);
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
  });
}

/** Delete an agent profile. Refuses master profiles (server enforces; we propagate the error). */
export function useDeleteAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteAgent(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
  });
}

// --- Tasks (global to-do store) ------------------------------------------

/** Tasks for a task database, scoped by `type` and (for calendar views) a due-date range. The params
 *  are part of the key so each view/range window caches separately. */
export function useTasks(params: TaskListParams) {
  return useQuery({ queryKey: ["tasks", params], queryFn: () => api.listTasks(params) });
}

/** After any task write, invalidate every cached task window (prefix match on `["tasks"]`). */
function useInvalidateTasks() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["tasks"] });
}

export function useCreateTask() {
  const invalidate = useInvalidateTasks();
  return useMutation({
    mutationFn: (input: TaskInput) => api.createTask(input),
    onSuccess: () => void invalidate(),
  });
}

export function useUpdateTask() {
  const invalidate = useInvalidateTasks();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: TaskInput }) => api.updateTask(id, patch),
    onSuccess: () => void invalidate(),
  });
}

export function useDeleteTask() {
  const invalidate = useInvalidateTasks();
  return useMutation({
    mutationFn: (id: string) => api.deleteTask(id),
    onSuccess: () => void invalidate(),
  });
}

// --- Notion import (SPEC §8.5) -------------------------------------------

/** Preview mutation — parses the upload, returns tree + outlines, persists nothing. */
export function useImportPreview() {
  return useMutation<ImportPreviewPayload, Error, ImportRequest>({
    mutationFn: (req) => api.importPreview(req),
  });
}

/** Commit mutation — creates the pages+blocks the preview returned. On success the page tree is
 *  refreshed so the new pages show up in the sidebar immediately. */
export function useImportCommit() {
  const queryClient = useQueryClient();
  return useMutation<ImportCommitPayload, Error, ImportRequest>({
    mutationFn: (req) => api.importCommit(req),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["tree"] });
    },
  });
}
