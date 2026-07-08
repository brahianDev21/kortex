// SPDX-License-Identifier: AGPL-3.0-or-later
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type UsageRange } from "./api";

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
