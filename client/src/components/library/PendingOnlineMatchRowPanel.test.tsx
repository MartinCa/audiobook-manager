import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PendingOnlineMatchRowPanel } from "./PendingOnlineMatchRowPanel";
import { pendingOnlineMatchApi } from "@/services/api";
import { notifications } from "@/lib/notifications";
import type { PendingOnlineMatchListItem } from "@/types/PendingOnlineMatch";

vi.mock("@/lib/notifications", () => ({
  notifications: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/services/api", () => ({
  pendingOnlineMatchApi: {
    selectResult: vi.fn(),
  },
  metadataSearchApi: {
    getProxyImageUrl: vi.fn((url: string) => url),
  },
}));

const baseItem: PendingOnlineMatchListItem = {
  audiobookId: 1,
  bookName: "The Way of Kings",
  authors: ["Brandon Sanderson"],
  searchedAt: "2026-01-01T00:00:00Z",
  sourceNames: ["Audible"],
  hasPendingRefresh: false,
  results: [
    {
      url: "https://www.audible.com/pd/1",
      source: "Audible",
      authors: ["Brandon Sanderson"],
      narrators: ["Michael Kramer"],
      bookName: "The Way of Kings",
      genres: [],
    },
    {
      url: "https://www.goodreads.com/book/2",
      source: "Goodreads",
      authors: ["Brandon Sanderson"],
      narrators: [],
      bookName: "The Way of Kings (Goodreads)",
      genres: [],
    },
  ],
};

// Stands in for the page's useSingleBookOperation().start: sends the request, resolving once it is accepted.
function renderPanel(item: PendingOnlineMatchListItem = baseItem) {
  const start = vi.fn((request: () => Promise<void>) => request());
  render(<PendingOnlineMatchRowPanel item={item} start={start} />);
  return { start };
}

describe("PendingOnlineMatchRowPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("warns that selecting a match replaces the book's existing pending metadata changes", () => {
    renderPanel({ ...baseItem, hasPendingRefresh: true });

    expect(screen.getByText(/already has pending metadata changes/i)).toBeInTheDocument();
    expect(screen.getByText(/selecting a match replaces them/i)).toBeInTheDocument();
  });

  it("shows no warning when the book has no pending metadata changes", () => {
    renderPanel();

    expect(screen.queryByText(/already has pending metadata changes/i)).not.toBeInTheDocument();
  });

  it("groups candidates into one tab per source with its count, showing the first source's card", () => {
    renderPanel();

    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Audible (1)",
      "Goodreads (1)",
    ]);
    expect(screen.getByText("The Way of Kings")).toBeInTheDocument();
    expect(screen.queryByText("The Way of Kings (Goodreads)")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /select this match/i })).toHaveLength(1);
  });

  // Regression: the result card's action column is flex-col from `sm` up, where the button's
  // `flex-1` (flex-basis 0%) sets its *height* basis and made it ignore h-8 - it collapsed to its
  // 20px line height. `sm:flex-none` takes it back out of the flex sizing there.
  it("keeps the select button's own height in the card's column layout (sm:flex-none)", () => {
    renderPanel();

    const button = screen.getByRole("button", { name: /select this match/i });
    expect(button.className).toContain("sm:flex-none");
  });

  it("shows each candidate's rating and review count from the stored snapshot", () => {
    renderPanel({
      ...baseItem,
      results: [{ ...baseItem.results[0]!, rating: "4.5", numberOfRatings: 2500 }],
    });

    expect(screen.getByTestId("result-rating")).toHaveTextContent("4.5 · 2,500 ratings");
  });

  it("shows a no-results message when the book has no candidates", () => {
    renderPanel({ ...baseItem, results: [] });

    expect(screen.getByText("No results found for this book.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /select this match/i })).not.toBeInTheDocument();
  });

  it("selecting a candidate sends selectResult with the book id and its index through the page's start", async () => {
    vi.mocked(pendingOnlineMatchApi.selectResult).mockResolvedValue(undefined);
    const { start } = renderPanel();

    // Goodreads candidate: index 1 in the flat list although it is the only card in its tab
    await userEvent.click(screen.getByRole("tab", { name: "Goodreads (1)" }));
    fireEvent.click(screen.getByRole("button", { name: /select this match/i }));

    await waitFor(() => {
      expect(pendingOnlineMatchApi.selectResult).toHaveBeenCalledWith(1, 1);
    });
    expect(start).toHaveBeenCalledTimes(1);
    // The outcome is the page's to report (the row has collapsed by then), not the panel's.
    expect(notifications.success).not.toHaveBeenCalled();
  });

  it("shows an error toast when selecting a candidate fails", async () => {
    vi.mocked(pendingOnlineMatchApi.selectResult).mockRejectedValue(new Error("Network error"));
    renderPanel();

    fireEvent.click(screen.getAllByRole("button", { name: /select this match/i })[0]!);

    await waitFor(() => {
      expect(notifications.error).toHaveBeenCalled();
    });
  });

  it("disables every select button while one selection is in flight", async () => {
    let resolveSelect: (() => void) | undefined;
    vi.mocked(pendingOnlineMatchApi.selectResult).mockReturnValue(
      new Promise<void>((resolve) => {
        resolveSelect = resolve;
      }),
    );
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: /select this match/i }));

    // The other source's tab is not mounted yet; its button must come up disabled too
    await userEvent.click(screen.getByRole("tab", { name: "Goodreads (1)" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /select this match/i })).toBeDisabled();
    });

    resolveSelect?.();
  });
});
