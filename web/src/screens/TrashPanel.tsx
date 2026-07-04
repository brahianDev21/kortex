// SPDX-License-Identifier: AGPL-3.0-or-later
// Trash view (SPEC §8.3). Soft-deleted pages, most-recently-deleted first, each restorable with its
// subtree intact. Restoring puts the page back in the tree.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useInvalidateTree } from "../lib/queries";
import { Button, Spinner } from "../ui";

export function TrashPanel(): JSX.Element {
  const queryClient = useQueryClient();
  const invalidateTree = useInvalidateTree();
  const trashQ = useQuery({ queryKey: ["trash"], queryFn: api.listTrash });

  async function restore(id: string): Promise<void> {
    await api.restorePage(id);
    await queryClient.invalidateQueries({ queryKey: ["trash"] });
    void invalidateTree();
  }

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <h1 className="font-display text-2xl font-semibold tracking-tight">Trash</h1>
      <p className="mt-2 text-sm text-muted">Deleted pages stay here until you restore them.</p>

      <div className="mt-6">
        {trashQ.isLoading ? (
          <Spinner label="Loading trash…" />
        ) : trashQ.data && trashQ.data.length > 0 ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {trashQ.data.map((page) => (
              <li key={page.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <span className="truncate text-sm text-text">{page.title}</span>
                <Button variant="ghost" onClick={() => void restore(page.id)}>
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-faint">
            Nothing in the trash.
          </p>
        )}
      </div>
    </div>
  );
}
