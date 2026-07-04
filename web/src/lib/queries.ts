// SPDX-License-Identifier: AGPL-3.0-or-later
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
