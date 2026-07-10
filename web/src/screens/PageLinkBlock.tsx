// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The `pageLink` custom block (SPEC §8.3) — an in-document reference to a subpage, so "create a page
// inside this one" produces something you can actually see and click in the body, not just a new row in
// the sidebar tree.
//
// Both the user (via the "New subpage" slash-menu item) and a page agent (via the `create_subpage` tool,
// which appends this exact block shape — see server/src/agent/orchestrator.ts) write the same block, so
// there is one render path for both.
//
// Navigation is delivered through a ref rather than a prop: BlockNote instantiates block components
// itself, so we can't pass a callback down the tree. The ref keeps the schema stable across renders while
// still reading a fresh navigate function on click.
import type { MutableRefObject } from "react";
import { createReactBlockSpec } from "@blocknote/react";

export type NavigateToPage = (pageId: string) => void;

/**
 * Build the `pageLink` block spec. In @blocknote/react 0.51 `createReactBlockSpec` returns a *factory*,
 * so the schema entry is `pageLink: createPageLinkSpec(ref)()`.
 */
export function createPageLinkSpec(navRef: MutableRefObject<NavigateToPage>) {
  return createReactBlockSpec(
    {
      type: "pageLink",
      // `content: "none"` — the title lives in props, not in editable inline content. A user renames the
      // page from the page itself (or the tree), never by typing over the link.
      content: "none",
      propSchema: {
        pageId: { default: "" },
        title: { default: "Untitled" },
      },
    },
    {
      render: (props) => {
        const { pageId, title } = props.block.props;
        return (
          <button
            type="button"
            // `contentEditable={false}` keeps ProseMirror from treating the button as editable text —
            // without it, clicks place a caret instead of firing onClick.
            contentEditable={false}
            data-page-link={pageId}
            onClick={() => {
              if (pageId) navRef.current(pageId);
            }}
            className="my-1 flex w-full items-center gap-2 rounded border border-border bg-surface-2/40 px-3 py-2 text-left text-sm text-text transition-colors hover:bg-surface-2"
          >
            <span aria-hidden className="text-faint">
              ▤
            </span>
            <span className="underline decoration-border underline-offset-4">{title}</span>
          </button>
        );
      },
    }
  );
}
