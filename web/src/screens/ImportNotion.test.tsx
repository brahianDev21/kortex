// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ImportCommitPayload, ImportPreviewPayload } from "../lib/api";

const previewMutate = vi.fn();
const commitMutate = vi.fn();

vi.mock("../lib/queries", () => ({
  useImportPreview: vi.fn(),
  useImportCommit: vi.fn(),
}));

import { useImportPreview, useImportCommit } from "../lib/queries";
import { ImportNotion } from "./ImportNotion";

const PREVIEW: ImportPreviewPayload = {
  tree: [
    {
      path: "Top a.md",
      title: "Top",
      rootBlockIds: ["imp_h1top_1"],
      doc: [],
      children: [
        {
          path: "Top/Sub b.md",
          title: "Sub",
          rootBlockIds: ["imp_h2sub_1"],
          doc: [],
          children: [],
        },
      ],
    },
  ],
  outlines: [
    {
      path: "Top a.md",
      title: "Top",
      outline: [
        { id: "imp_h1top_1", type: "h1", summary: "Top heading", depth: 0 },
        { id: "imp_ptopbody_2", type: "paragraph", summary: "Some text", depth: 0 },
      ],
    },
    {
      path: "Top/Sub b.md",
      title: "Sub",
      outline: [{ id: "imp_h2sub_1", type: "h2", summary: "Sub heading", depth: 0 }],
    },
  ],
};

const COMMIT: ImportCommitPayload = {
  pages: [
    { id: "p1", title: "Top", parentId: null },
    { id: "p2", title: "Sub", parentId: null },
  ],
};

function renderImport(onDone?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ImportNotion {...(onDone ? { onDone } : {})} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useImportPreview).mockReturnValue({
    mutateAsync: previewMutate,
    mutate: previewMutate,
    isPending: false,
  } as unknown as ReturnType<typeof useImportPreview>);
  vi.mocked(useImportCommit).mockReturnValue({
    mutateAsync: commitMutate,
    mutate: commitMutate,
    isPending: false,
  } as unknown as ReturnType<typeof useImportCommit>);
});

describe("ImportNotion", () => {
  it("renders the upload affordance and the heading copy", () => {
    renderImport();
    expect(screen.getByText("Import from Notion")).toBeInTheDocument();
    expect(screen.getByText(/Drag a \.md or \.zip file here/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose file" })).toBeInTheDocument();
  });

  it("previews when a file is selected — shows the page tree and outline", async () => {
    previewMutate.mockResolvedValue(PREVIEW);
    renderImport();

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["# Top\n\nHello"], "top.md", { type: "text/markdown" });
    await userEvent.upload(fileInput, file);

    // The page tree renders.
    await waitFor(() => expect(screen.getByText("Top", { selector: "button" })).toBeInTheDocument());
    expect(screen.getByText("Sub", { selector: "button" })).toBeInTheDocument();

    // The first page is auto-selected; its outline is visible.
    expect(screen.getByText("h1")).toBeInTheDocument();
    expect(screen.getByText("Some text")).toBeInTheDocument();
  });

  it("commits and calls onDone when Confirm import is clicked", async () => {
    previewMutate.mockResolvedValue(PREVIEW);
    commitMutate.mockResolvedValue(COMMIT);
    const onDone = vi.fn();
    renderImport(onDone);

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["# Top"], "top.md", { type: "text/markdown" });
    await userEvent.upload(fileInput, file);

    const confirm = await screen.findByRole("button", { name: /Confirm import/ });
    await userEvent.click(confirm);

    await waitFor(() => expect(commitMutate).toHaveBeenCalled());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("surfaces a preview error and does not enable confirm", async () => {
    previewMutate.mockRejectedValue(new Error("Could not parse this file"));
    renderImport();

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["garbage"], "x.md", { type: "text/markdown" });
    await userEvent.upload(fileInput, file);

    expect(await screen.findByText("Could not parse this file")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Confirm import/ })).not.toBeInTheDocument();
  });
});
