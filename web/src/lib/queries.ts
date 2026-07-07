// SPDX-License-Identifier: AGPL-3.0-or-later
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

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

/** Aggregated usage + spend powering the dashboard (SPEC §8). */
export function useUsage() {
  return useQuery({ queryKey: ["usage"], queryFn: api.usage });
}

/**
 * Change the workspace's default model. Invalidates both the onboarding status (so the sidebar's
 * model tag updates everywhere) and the usage query (so a newly-chosen model starts contributing to
 * the breakdown the next turn).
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
