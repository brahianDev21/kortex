// SPDX-License-Identifier: AGPL-3.0-or-later
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

/** The four themes are static for a given backend build — fetch once and keep. */
export function usePalettes() {
  return useQuery({ queryKey: ["palettes"], queryFn: api.palettes, staleTime: Infinity });
}
