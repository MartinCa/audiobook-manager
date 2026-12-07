import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { createRouter, createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { routeTree } from "@/routeTree.gen";
import { SignalREvents } from "@/constants/signalrEvents";
import { SignalRContext } from "@/context/SignalRContext";
import { ThemeProvider } from "@/components/theme-provider";
import { notifications } from "@/lib/notifications";

vi.mock("@/lib/notifications", () => ({
  notifications: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/services/api", () => ({
  browseApi: {
    getAudiobookDetail: vi.fn(),
    getCoverUrl: vi.fn((id: number) => `/api/browse/audiobooks/${id}/cover`),
    getFileUrl: vi.fn((id: number) => `/api/browse/audiobooks/${id}/file`),
    getCoverThumbnailUrl: vi.fn((id: number) => `/api/browse/audiobooks/${id}/cover?size=128`),
  },
  audiobookApi: {
    updateBook: vi.fn(),
    deleteAudiobook: vi.fn(),
    checkTargetPath: vi.fn().mockResolvedValue({ exists: false, targetPath: "/library/Book.m4b" }),
    generateNewPath: vi.fn().mockResolvedValue("Author/Book/Book.m4b"),
    getSeriesPartConflicts: vi.fn().mockResolvedValue({ conflicts: [], truncated: false }),
  },
  consistencyApi: {
    getIssuesByAudiobook: vi.fn().mockResolvedValue([]),
    resolveIssue: vi.fn(),
    recheckAudiobook: vi.fn().mockResolvedValue([]),
  },
  filesApi: {
    getCoverUrl: vi.fn((path: string) => `/api/files/cover?path=${encodeURIComponent(path)}`),
    getDirectoryContents: vi.fn().mockResolvedValue([]),
    deleteBook: vi.fn(),
  },
  settingsApi: {
    getLanguages: vi.fn().mockResolvedValue({ languages: [] }),
    getBookQualifiers: vi.fn().mockResolvedValue({ qualifiers: [] }),
  },
  similarValuesApi: {
    getAutocomplete: vi.fn().mockResolvedValue([]),
    getEntryStatus: vi.fn().mockResolvedValue({
      value: "",
      status: "new",
      exactMatch: null,
      similarMatches: [],
    }),
  },
  metadataRefreshApi: {
    refreshAudiobook: vi.fn(),
    startBulkRefresh: vi.fn().mockResolvedValue(undefined),
    getPendingPage: vi.fn(),
    getPendingSummary: vi.fn().mockResolvedValue([]),
    getPendingForAudiobook: vi.fn(),
    dismissPending: vi.fn().mockResolvedValue(undefined),
  },
  metadataSearchApi: {
    getServices: vi.fn().mockResolvedValue([{ name: "Goodreads", enabled: true }]),
    searchMultiple: vi.fn().mockResolvedValue({ results: [], sourceStatuses: [] }),
    getBookDetails: vi.fn(),
  },
}));

import {
  browseApi,
  audiobookApi,
  consistencyApi,
  metadataRefreshApi,
  metadataSearchApi,
  settingsApi,
  similarValuesApi,
} from "@/services/api";

describe("BookDetail", () => {
  let queryClient: QueryClient;

  const mockSignalRValue = {
    connection: null,
    isConnected: false,
    on: vi.fn(),
    off: vi.fn(),
    onReconnected: vi.fn(),
    offReconnected: vi.fn(),
  };

  const sampleBookDetail = {
    id: 42,
    bookName: "The Way of Kings",
    subtitle: null,
    series: "The Stormlight Archive",
    seriesPart: "1",
    year: 2010,
    authors: ["Brandon Sanderson"],
    narrators: ["Michael Kramer", "Kate Reading"],
    genres: ["Fantasy"],
    description: "An epic fantasy story.",
    copyright: null,
    publisher: "Tor Books",
    language: "eng",
    rating: "4.8",
    asin: "B003P2WO5E",
    www: "https://example.com",
    filePath: "/library/Brandon Sanderson/The Way of Kings.m4b",
    fileName: "The Way of Kings.m4b",
    sizeInBytes: 1048576000,
    durationInSeconds: 164000,
    authorRefs: [{ id: 7, name: "Brandon Sanderson" }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue(sampleBookDetail);
    vi.mocked(audiobookApi.deleteAudiobook).mockResolvedValue();
    vi.mocked(audiobookApi.updateBook).mockResolvedValue();
    vi.mocked(audiobookApi.getSeriesPartConflicts).mockResolvedValue({
      conflicts: [],
      truncated: false,
    });
    vi.mocked(consistencyApi.getIssuesByAudiobook).mockResolvedValue([]);
  });

  function renderWithProviders(path = "/library/book/42") {
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [path] }),
    });

    const result = render(
      <ThemeProvider defaultTheme="system" storageKey="theme">
        <SignalRContext.Provider value={mockSignalRValue}>
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </SignalRContext.Provider>
      </ThemeProvider>,
    );

    return { ...result, router };
  }

  // ---- Read-only default route ----

  it("renders the read-only detail page with author and series links by default", async () => {
    renderWithProviders();

    expect(await screen.findByText(/Brandon Sanderson — The Way of Kings/)).toBeInTheDocument();

    // The form is not on the default route.
    expect(screen.queryByDisplayValue("The Way of Kings")).not.toBeInTheDocument();

    // Author link uses the id from the additive authorRefs field.
    const authorLink = screen.getByRole("link", { name: "Brandon Sanderson" });
    expect(authorLink.getAttribute("href")).toBe("/library/authors/7");

    const seriesLink = screen.getByRole("link", { name: "The Stormlight Archive" });
    expect(seriesLink.getAttribute("href")).toBe("/library/series/The%20Stormlight%20Archive");

    expect(screen.getByText("· part 1")).toBeInTheDocument();
    expect(screen.getByText(/An epic fantasy story\./)).toBeInTheDocument();
  });

  it("offers a download of the audiobook file in view mode", async () => {
    renderWithProviders();
    await screen.findByText(/Brandon Sanderson — The Way of Kings/);

    const download = screen.getByRole("link", { name: /Download/ });
    expect(download.getAttribute("href")).toBe(
      `/api/browse/audiobooks/${sampleBookDetail.id}/file`,
    );
    expect(download).toHaveAttribute("download");
  });

  it("does not offer the download in edit mode", async () => {
    renderWithProviders("/library/book/42/edit");
    // The editor is the edit route's own content; wait for it so the absence check is not vacuous.
    expect(await screen.findByDisplayValue("The Way of Kings")).toBeInTheDocument();

    expect(screen.queryByRole("link", { name: /Download/ })).not.toBeInTheDocument();
  });

  it("keeps a minimum width on the header title so the action buttons wrap below it on mobile", async () => {
    // jsdom has no layout engine, so the class is asserted instead of the wrapping itself. Without
    // a minimum the title (flex-1, basis 0) never triggers a wrap and is squeezed to one
    // character per line beside the Refresh/Unsaved/Done/Saving controls.
    renderWithProviders();

    await screen.findByText(/Brandon Sanderson — The Way of Kings/);

    const title = screen.getByTestId("book-header-title");
    expect(title).toHaveClass("min-w-[min(100%,18rem)]");
    expect(title).not.toHaveClass("min-w-0");
  });

  it("lists every series with its part and links, the primary first and marked", async () => {
    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue({
      ...sampleBookDetail,
      additionalSeries: [
        { seriesName: "Cosmere", seriesPart: "2" },
        { seriesName: "Sanderson / Universe", seriesPart: null },
      ],
    });
    renderWithProviders();

    const primary = await screen.findByRole("link", { name: "The Stormlight Archive" });
    const cosmere = screen.getByRole("link", { name: "Cosmere" });
    const slashed = screen.getByRole("link", { name: "Sanderson / Universe" });

    expect(cosmere.getAttribute("href")).toBe("/library/series/Cosmere");
    // A series name with a slash is a path param on the client route, encoded rather than split.
    expect(slashed.getAttribute("href")).toBe("/library/series/Sanderson%20%2F%20Universe");
    // Primary first, then the additional series in their stored order.
    expect(
      primary.compareDocumentPosition(cosmere) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      cosmere.compareDocumentPosition(slashed) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("· part 1")).toBeInTheDocument();
    expect(screen.getByText("· part 2")).toBeInTheDocument();
    // Exactly one primary marker.
    expect(screen.getAllByText("Primary")).toHaveLength(1);
    expect(primary.closest("li")).toHaveTextContent("Primary");
  });

  it("shows no primary marker for a book with a single series", async () => {
    renderWithProviders();

    await screen.findByRole("link", { name: "The Stormlight Archive" });
    expect(screen.queryByText("Primary")).not.toBeInTheDocument();
  });

  it("renders the subtitle on the read-only detail page", async () => {
    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue({
      ...sampleBookDetail,
      subtitle: "Part One of the Stormlight Archive",
    });

    renderWithProviders();

    expect(await screen.findByText(/Part One of the Stormlight Archive/)).toBeInTheDocument();
  });

  it("renders the language display name, not the raw ISO code, on the read-only page", async () => {
    vi.mocked(settingsApi.getLanguages).mockResolvedValue({
      defaultCode: "en",
      languages: [
        { code: "en", displayName: "English", aliases: ["en", "eng", "english"] },
        { code: "da", displayName: "Danish", aliases: ["da", "dan", "danish", "dansk"] },
      ],
    });

    renderWithProviders();

    // sampleBookDetail.language is "eng" (an alias, as older m4b tags carry); the page must
    // show "English", never the stored code.
    expect(await screen.findByText("English")).toBeInTheDocument();
    expect(screen.queryByText(/^eng$/)).toBeNull();
  });

  it("shows the book's cover on the read-only page", async () => {
    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue({
      ...sampleBookDetail,
      coverFilePath: "/library/Brandon Sanderson/cover.jpg",
    });

    renderWithProviders();

    const cover = await screen.findByRole("img", { name: "The Way of Kings" });
    expect(cover.getAttribute("src")).toBe("/api/browse/audiobooks/42/cover");
    expect(screen.queryByText("No cover")).toBeNull();
  });

  it("shows a placeholder instead of a cover image when the book has no cover", async () => {
    renderWithProviders();

    expect(await screen.findByText("No cover")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "The Way of Kings" })).toBeNull();
  });

  it("falls back to the placeholder when the cover image fails to load", async () => {
    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue({
      ...sampleBookDetail,
      coverFilePath: "/library/Brandon Sanderson/cover.jpg",
    });

    renderWithProviders();

    fireEvent.error(await screen.findByRole("img", { name: "The Way of Kings" }));

    expect(await screen.findByText("No cover")).toBeInTheDocument();
  });

  it("renders the book detail fields in the agreed order, with Book name present", async () => {
    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue({
      ...sampleBookDetail,
      subtitle: "Part One of the Stormlight Archive",
      copyright: "2010 Tor",
      www: "https://example.com",
    });

    const { container } = renderWithProviders();
    await screen.findByText(/Brandon Sanderson — The Way of Kings/);

    const labels = Array.from(container.querySelectorAll(".text-xs.font-semibold.uppercase"))
      .map((el) => el.textContent.trim())
      .filter((t) => t.length > 0);
    const start = labels.indexOf("Authors");
    expect(labels.slice(start, start + 15)).toEqual([
      "Authors",
      "Narrators",
      "Book name",
      "Qualifiers",
      "Subtitle",
      "Series",
      "Year",
      "Genres",
      "Language",
      "Description",
      "Rating",
      "Web link",
      "Publisher",
      "Copyright",
      "ASIN",
    ]);
  });

  it("shows a book's qualifiers as badges in the header and in the details", async () => {
    vi.mocked(settingsApi.getBookQualifiers).mockResolvedValue({
      qualifiers: [
        { key: "abridged", label: "Abridged", suffix: " (Abridged)" },
        { key: "dramatized", label: "Dramatized", suffix: " (Dramatized)" },
      ],
    });
    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue({
      ...sampleBookDetail,
      qualifiers: ["dramatized", "abridged"],
    });

    renderWithProviders();
    await screen.findByText(/Brandon Sanderson — The Way of Kings/);

    // One set in the page header, one in the "Qualifiers" detail row; the header title itself
    // keeps the clean name - the suffix is only ever on disk.
    await waitFor(() => expect(screen.getAllByText("Abridged")).toHaveLength(2));
    expect(screen.getAllByText("Dramatized")).toHaveLength(2);
    expect(screen.queryByText(/The Way of Kings \(Dramatized\)/)).not.toBeInTheDocument();
  });

  it("shows None in the Qualifiers row for a book without any", async () => {
    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue({ ...sampleBookDetail });

    renderWithProviders();
    await screen.findByText(/Brandon Sanderson — The Way of Kings/);

    const row = screen.getByText("Qualifiers").parentElement;
    expect(row).toHaveTextContent("None");
  });

  it("Edit is a real link to the edit route, and following it navigates there", async () => {
    const { router } = renderWithProviders();

    const editLink = await screen.findByRole("link", { name: /edit/i });
    expect(editLink).toHaveAttribute("href", "/library/book/42/edit");
    fireEvent.click(editLink);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library/book/42/edit");
    });
  });

  // The read-only page is a view, not an editor: every control on it must be a link or a
  // diagnostic, never one that mutates the book or its stored state. The editor on the /edit
  // route keeps those controls.
  it("read-only page exposes no mutation controls", async () => {
    vi.mocked(consistencyApi.getIssuesByAudiobook).mockResolvedValue([
      {
        id: 101,
        audiobookId: 42,
        bookName: "The Way of Kings",
        authors: ["Brandon Sanderson"],
        issueType: "TagMismatch",
        description: "m4b tags do not match library metadata: Year",
        expectedValue: JSON.stringify([{ field: "Year", value: "2010" }]),
        actualValue: JSON.stringify([{ field: "Year", value: "2011" }]),
        detectedAt: "2026-09-01T10:00:00Z",
      },
    ]);
    vi.mocked(metadataRefreshApi.getPendingForAudiobook).mockResolvedValue({
      audiobookId: 42,
      fetchedAt: "2026-09-01T10:00:00Z",
      sourceName: "Goodreads",
      sourceUrl: "https://example.com/book",
      payload: {
        url: "https://example.com/book",
        source: "Goodreads",
        authors: ["Brandon Sanderson"],
        bookName: "The Way of Kings",
      },
    });

    renderWithProviders();

    expect(await screen.findByText(/Brandon Sanderson — The Way of Kings/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /edit/i })).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: /save changes/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete audiobook/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /refresh now/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /dismiss/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /resolve/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /recheck/i })).not.toBeInTheDocument();
  });

  it("edit route retains the mutation controls", async () => {
    renderWithProviders("/library/book/42/edit");

    await screen.findByDisplayValue("The Way of Kings");

    expect(screen.getByRole("button", { name: /save changes/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /delete audiobook/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /refresh now/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /recheck/i })).toBeInTheDocument();
  });

  it("renders Back to Library as a real link with a stable href", async () => {
    const { router } = renderWithProviders();

    const backBtn = await screen.findByRole("link", { name: /back to library/i });
    // A real navigation link, not a history-dependent button: the href is stable regardless of
    // how the user reached the page (direct load, refresh, or an edit-form back-stack).
    expect(backBtn.tagName).toBe("A");
    expect(backBtn).toHaveAttribute("href", "/library");

    fireEvent.click(backBtn);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library");
    });
  });

  // ---- Edit route ----

  // Regression guard: the edit route wraps BookEditForm in a Card (view route does not), and the
  // entry fields' suggestion dropdown is an absolutely-positioned element - the kind of thing an
  // ancestor's `overflow-hidden` can silently clip. This renders the actual edit route (not just
  // SeriesField in isolation) so a future wrapper change that swallows the dropdown fails here
  // instead of only showing up as a user-reported "type-ahead does nothing on the edit page".
  it("shows the series type-ahead dropdown on the /edit route (Card-wrapped, unlike the view route)", async () => {
    vi.mocked(similarValuesApi.getAutocomplete).mockResolvedValue(["The Stormlight Archive"]);
    renderWithProviders("/library/book/42/edit");

    const seriesInput = await screen.findByPlaceholderText("Series name");
    fireEvent.change(seriesInput, { target: { value: "Storm" } });

    expect(
      await screen.findByRole("option", { name: "The Stormlight Archive" }),
    ).toBeInTheDocument();
  });

  it("renders the edit form with book metadata on the /edit route", async () => {
    renderWithProviders("/library/book/42/edit");

    expect(await screen.findByDisplayValue("The Way of Kings")).toBeInTheDocument();
    expect(screen.getByText("Brandon Sanderson")).toBeInTheDocument();
    expect(screen.getByDisplayValue("The Stormlight Archive")).toBeInTheDocument();
    expect(screen.getByDisplayValue("2010")).toBeInTheDocument();
  });

  it("deletes audiobook using audiobookApi.deleteAudiobook with database removal", async () => {
    renderWithProviders("/library/book/42/edit");

    const deleteTrigger = await screen.findByRole("button", { name: /delete audiobook/i });
    fireEvent.click(deleteTrigger);

    // Confirmation dialog opens
    expect(await screen.findByText(/removes the audiobook directory/i)).toBeInTheDocument();

    const confirmButton = screen.getByRole("button", { name: /delete permanently/i });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(audiobookApi.deleteAudiobook).toHaveBeenCalledWith(42);
    });

    await waitFor(() => {
      expect(notifications.success).toHaveBeenCalledWith("Audiobook deleted from library");
    });
  });

  it("shows informative info toast when media file was found on disk during resolve", async () => {
    vi.mocked(consistencyApi.getIssuesByAudiobook).mockResolvedValue([
      {
        id: 101,
        audiobookId: 42,
        bookName: "The Way of Kings",
        authors: ["Brandon Sanderson"],
        issueType: "MissingMediaFile",
        description: "Media file not found",
        expectedValue: sampleBookDetail.filePath,
        actualValue: null,
        detectedAt: "2026-09-01T10:00:00Z",
      },
    ]);

    vi.mocked(consistencyApi.resolveIssue).mockResolvedValue({
      issueId: 101,
      issueType: "MissingMediaFile",
      actionTaken: "file_recovered",
      message:
        "Media file was found on disk. Preserved audiobook and refreshed consistency status.",
    });

    renderWithProviders("/library/book/42/edit");

    const resolveBtn = await screen.findByRole("button", { name: /resolve/i });
    fireEvent.click(resolveBtn);

    await waitFor(() => {
      expect(consistencyApi.resolveIssue).toHaveBeenCalledWith(101);
    });

    await waitFor(() => {
      expect(notifications.info).toHaveBeenCalledWith(
        "Media file was found on disk. Preserved audiobook and refreshed consistency status.",
      );
    });
  });

  it("invalidates consistency and books queries after single-book recheck", async () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    renderWithProviders("/library/book/42/edit");

    const recheckBtn = await screen.findByRole("button", { name: /recheck/i });
    fireEvent.click(recheckBtn);

    await waitFor(() => {
      expect(consistencyApi.recheckAudiobook).toHaveBeenCalledWith(42);
    });

    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => arg?.queryKey);
      expect(keys).toContainEqual(["bookDetail", 42]);
      expect(keys).toContainEqual(["consistency"]);
      expect(keys).toContainEqual(["books"]);
      expect(keys).toContainEqual(["missingTagsAudiobooks"]);
    });
  });

  // Regression: a single-book save (e.g. editing just SeriesPart) used to invalidate only
  // bookDetail and the metadata-refresh keys, leaving the series detail page's owned-books
  // roster (a separate query family) stale for its 30s staleTime - a series part edited here
  // did not show up on the series page until a manual refresh.
  it("invalidates series-detail queries after a single-book save completes", async () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    renderWithProviders("/library/book/42/edit");
    await screen.findByDisplayValue("The Way of Kings");

    const handlerFor = (event: string) => {
      const call = mockSignalRValue.on.mock.calls.find(([name]) => name === event);
      expect(call, `a ${event} handler was registered`).toBeDefined();
      return call![1] as (data: never) => void;
    };
    handlerFor(SignalREvents.AudiobookSaveComplete)({ audiobookId: 42 } as never);

    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => arg?.queryKey);
      expect(keys).toContainEqual(["seriesDetail"]);
      expect(keys).toContainEqual(["missingTagsAudiobooks"]);
    });
  });

  // Regression: applying pending metadata on the book page invalidated only this book's
  // ["metadataRefresh", "pending", id] entry, so the metadata-refresh page's paged list (keyed by
  // page/size/filters) stayed cached and still showed the book as pending on navigating back.
  it("invalidates the whole metadata-refresh family after a save completes", async () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    renderWithProviders("/library/book/42/edit");
    await screen.findByDisplayValue("The Way of Kings");

    const call = mockSignalRValue.on.mock.calls.find(
      ([name]) => name === SignalREvents.AudiobookSaveComplete,
    );
    expect(call).toBeDefined();
    (call![1] as (data: never) => void)({ audiobookId: 42 } as never);

    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => arg?.queryKey);
      expect(keys).toContainEqual(["metadataRefresh"]);
    });
  });

  it("invalidates consistency and books queries after resolving an issue", async () => {
    vi.mocked(consistencyApi.getIssuesByAudiobook).mockResolvedValue([
      {
        id: 101,
        audiobookId: 42,
        bookName: "The Way of Kings",
        authors: ["Brandon Sanderson"],
        issueType: "TagMismatch",
        description: "m4b tags do not match library metadata: Year",
        expectedValue: JSON.stringify([{ field: "Year", value: "2010" }]),
        actualValue: JSON.stringify([{ field: "Year", value: "2011" }]),
        detectedAt: "2026-09-01T10:00:00Z",
      },
    ]);
    vi.mocked(consistencyApi.resolveIssue).mockResolvedValue({
      issueId: 101,
      issueType: "TagMismatch",
      actionTaken: "resolved",
      message: "Tags and file path updated.",
    });

    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    renderWithProviders("/library/book/42/edit");

    const resolveBtn = await screen.findByRole("button", { name: /resolve/i });
    fireEvent.click(resolveBtn);

    await waitFor(() => {
      expect(consistencyApi.resolveIssue).toHaveBeenCalledWith(101);
    });

    await waitFor(() => {
      const keys = invalidateSpy.mock.calls.map(([arg]) => arg?.queryKey);
      expect(keys).toContainEqual(["bookDetail", 42]);
      expect(keys).toContainEqual(["consistency"]);
      expect(keys).toContainEqual(["books"]);
      expect(keys).toContainEqual(["missingTagsAudiobooks"]);
    });
  });

  it("shows the pending metadata banner when a snapshot exists for the book", async () => {
    vi.mocked(metadataRefreshApi.getPendingForAudiobook).mockResolvedValue({
      audiobookId: 42,
      fetchedAt: "2026-09-01T10:00:00Z",
      sourceName: "Goodreads",
      sourceUrl: "https://example.com/book",
      payload: {
        url: "https://example.com/book",
        source: "Goodreads",
        authors: ["Brandon Sanderson"],
        narrators: ["Michael Kramer"],
        bookName: "The Way of Kings",
        genres: ["Epic Fantasy"],
      },
    });

    renderWithProviders();

    expect(await screen.findByText(/pending metadata changes from goodreads/i)).toBeInTheDocument();
    // Read-only page: Review Changes is a link into the editor, and Dismiss is a mutation
    // control the read-only page deliberately does not expose.
    expect(screen.getByRole("link", { name: /review changes/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /dismiss/i })).not.toBeInTheDocument();
  });

  it("dismisses the pending snapshot when Dismiss is clicked", async () => {
    vi.mocked(metadataRefreshApi.getPendingForAudiobook).mockResolvedValue({
      audiobookId: 42,
      fetchedAt: "2026-09-01T10:00:00Z",
      sourceName: "Goodreads",
      sourceUrl: "https://example.com/book",
      payload: {
        url: "https://example.com/book",
        source: "Goodreads",
        authors: ["Brandon Sanderson"],
        narrators: ["Michael Kramer"],
        bookName: "The Way of Kings",
        genres: ["Epic Fantasy"],
      },
    });

    renderWithProviders("/library/book/42/edit");

    const dismissBtn = await screen.findByRole("button", { name: /dismiss/i });
    fireEvent.click(dismissBtn);

    await waitFor(() => {
      expect(metadataRefreshApi.dismissPending).toHaveBeenCalledWith(42);
    });
    await waitFor(() => {
      expect(notifications.success).toHaveBeenCalledWith("Pending metadata changes discarded");
    });
  });

  it("runs Refresh Now and opens the pending review when differences remain", async () => {
    vi.mocked(metadataRefreshApi.refreshAudiobook).mockResolvedValue({
      success: true,
      hasDifferences: true,
      differences: [{ field: "BookName", libraryValue: "Old", sourceValue: "New" }],
      sourceName: "Goodreads",
      error: null,
    });
    // After a refresh with differences a pending snapshot appears.
    vi.mocked(metadataRefreshApi.getPendingForAudiobook)
      .mockResolvedValueOnce(undefined) // first (initial) fetch: no snapshot yet
      .mockResolvedValue({
        audiobookId: 42,
        fetchedAt: "2026-09-01T10:00:00Z",
        sourceName: "Goodreads",
        sourceUrl: "https://example.com/book",
        payload: {
          url: "https://example.com/book",
          source: "Goodreads",
          authors: ["Brandon Sanderson"],
          narrators: ["Michael Kramer"],
          bookName: "The Way of Kings",
          genres: ["Epic Fantasy"],
        },
      });

    renderWithProviders("/library/book/42/edit");

    const refreshBtn = await screen.findByRole("button", { name: /refresh now/i });
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(metadataRefreshApi.refreshAudiobook).toHaveBeenCalledWith(42);
    });
    // The applied snapshot refetches and the TagPreviewDialog (which doubles as the review step)
    // opens with the diff table.
    expect(await screen.findByText("Metadata Preview & Diff")).toBeInTheDocument();
  });

  it("shows an up-to-date toast when Refresh Now finds no differences", async () => {
    vi.mocked(metadataRefreshApi.refreshAudiobook).mockResolvedValue({
      success: true,
      hasDifferences: false,
      differences: [],
      sourceName: "Goodreads",
      error: null,
    });

    renderWithProviders("/library/book/42/edit");

    const refreshBtn = await screen.findByRole("button", { name: /refresh now/i });
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(metadataRefreshApi.refreshAudiobook).toHaveBeenCalledWith(42);
    });
    await waitFor(() => {
      expect(notifications.success).toHaveBeenCalledWith("Metadata up to date (Goodreads)");
    });
  });

  it("dismisses the pending snapshot only after the applying save completes", async () => {
    vi.mocked(metadataRefreshApi.getPendingForAudiobook).mockResolvedValue({
      audiobookId: 42,
      fetchedAt: "2026-09-01T10:00:00Z",
      sourceName: "Goodreads",
      sourceUrl: "https://example.com/book",
      payload: {
        url: "https://example.com/book",
        source: "Goodreads",
        authors: ["Brandon Sanderson"],
        narrators: ["Michael Kramer"],
        bookName: "The Way of Kings",
        genres: ["Epic Fantasy"],
      },
    });

    renderWithProviders("/library/book/42/edit");

    const reviewBtn = await screen.findByRole("button", { name: /review changes/i });
    fireEvent.click(reviewBtn);
    const applyBtn = await screen.findByRole("button", { name: /apply all/i });
    fireEvent.click(applyBtn);

    // Applying starts a save carrying the pending-refresh marker.
    await waitFor(() => {
      expect(audiobookApi.updateBook).toHaveBeenCalledWith(
        42,
        expect.objectContaining({ metadataAppliedFromSearch: true }),
      );
    });

    // Simulate the save completing on the SignalR channel.
    const handlerFor = (event: string) => {
      const call = mockSignalRValue.on.mock.calls.find(([name]) => name === event);
      expect(call, `a ${event} handler was registered`).toBeDefined();
      return call![1] as (data: never) => void;
    };
    handlerFor(SignalREvents.AudiobookSaveComplete)({ audiobookId: 42 } as never);

    await waitFor(() => {
      expect(metadataRefreshApi.dismissPending).toHaveBeenCalledWith(42);
    });
  });

  it("never lets a failed or cancelled apply save dismiss the pending snapshot on a later save", async () => {
    vi.mocked(metadataRefreshApi.getPendingForAudiobook).mockResolvedValue({
      audiobookId: 42,
      fetchedAt: "2026-09-01T10:00:00Z",
      sourceName: "Goodreads",
      sourceUrl: "https://example.com/book",
      payload: {
        url: "https://example.com/book",
        source: "Goodreads",
        authors: ["Brandon Sanderson"],
        narrators: ["Michael Kramer"],
        bookName: "The Way of Kings",
        genres: ["Epic Fantasy"],
      },
    });
    // The apply's save queueing fails (network/queue error) before a background save starts.
    vi.mocked(audiobookApi.updateBook).mockRejectedValueOnce(new Error("queue refused"));

    renderWithProviders("/library/book/42/edit");

    const reviewBtn = await screen.findByRole("button", { name: /review changes/i });
    fireEvent.click(reviewBtn);
    const applyBtn = await screen.findByRole("button", { name: /apply all/i });
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(audiobookApi.updateBook).toHaveBeenCalledTimes(1);
    });
    // The failed attempt must not arm the dismiss-after-completion flow.
    const handlerFor = (event: string) => {
      const call = mockSignalRValue.on.mock.calls.find(([name]) => name === event);
      expect(call, `a ${event} handler was registered`).toBeDefined();
      return call![1] as (data: never) => void;
    };
    handlerFor(SignalREvents.AudiobookSaveComplete)({ audiobookId: 42 } as never);

    // A later, unrelated save (from the edit form, no marker) completes; it must not dismiss the
    // snapshot the user never applied.
    expect(metadataRefreshApi.dismissPending).not.toHaveBeenCalled();
  });

  it("never dismisses a pending snapshot after an unrelated manual save", async () => {
    vi.mocked(metadataRefreshApi.getPendingForAudiobook).mockResolvedValue({
      audiobookId: 42,
      fetchedAt: "2026-09-01T10:00:00Z",
      sourceName: "Goodreads",
      sourceUrl: "https://example.com/book",
      payload: {
        url: "https://example.com/book",
        source: "Goodreads",
        authors: ["Brandon Sanderson"],
        narrators: ["Michael Kramer"],
        bookName: "The Way of Kings",
        genres: ["Epic Fantasy"],
      },
    });

    renderWithProviders("/library/book/42/edit");
    await screen.findByText(/pending metadata changes from goodreads/i);

    // An ordinary save (no pending-refresh marker) completes...
    const handlerFor = (event: string) => {
      const call = mockSignalRValue.on.mock.calls.find(([name]) => name === event);
      expect(call, `a ${event} handler was registered`).toBeDefined();
      return call![1] as (data: never) => void;
    };
    handlerFor(SignalREvents.AudiobookSaveComplete)({ audiobookId: 42 } as never);

    // ...and completes again later; neither should dismiss the untouched pending snapshot.
    handlerFor(SignalREvents.AudiobookSaveComplete)({ audiobookId: 42 } as never);

    await waitFor(() => {
      expect(audiobookApi.updateBook).not.toHaveBeenCalled();
    });
    expect(metadataRefreshApi.dismissPending).not.toHaveBeenCalled();
  });

  // Regression test for Issue A: the old apply built and saved an Audiobook directly in BookDetail
  // (applyPendingRefreshSelection), bypassing the mounted form, so the form kept showing the stale
  // pre-apply values after the background save completed and the detail query refetched. The apply
  // must land in the mounted form's own state, so the form displays the applied series the moment
  // Apply All is clicked - before any save-complete SignalR event.
  it("shows the pending snapshot's series in the mounted form immediately when Apply All is clicked", async () => {
    vi.mocked(metadataRefreshApi.getPendingForAudiobook).mockResolvedValue({
      audiobookId: 42,
      fetchedAt: "2026-09-01T10:00:00Z",
      sourceName: "Goodreads",
      sourceUrl: "https://example.com/book",
      payload: {
        url: "https://example.com/book",
        source: "Goodreads",
        authors: ["Brandon Sanderson"],
        narrators: ["Michael Kramer"],
        bookName: "The Way of Kings",
        seriesName: "Different Series",
        seriesPart: "5",
        genres: ["Epic Fantasy"],
      },
    });

    renderWithProviders("/library/book/42/edit");

    // The book starts with the old series value.
    expect(await screen.findByDisplayValue("The Stormlight Archive")).toBeInTheDocument();

    const reviewBtn = screen.getByRole("button", { name: /review changes/i });
    fireEvent.click(reviewBtn);
    const applyBtn = await screen.findByRole("button", { name: /apply all/i });
    fireEvent.click(applyBtn);

    // The form itself now reflects the applied snapshot - no save-complete event needed.
    expect(await screen.findByDisplayValue("Different Series")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("The Stormlight Archive")).not.toBeInTheDocument();
  });

  // Regression test for the clearing semantics of a pending apply: the old
  // applyPendingRefreshSelection only copied narrators when the source reported a non-empty list
  // (result.narrators.length > 0), so a book whose source has no narrators kept the stale pair.
  // The routed-through-form apply must honor an empty source array, so the save carries [].
  it("clears narrators in the applying save when the pending snapshot reports none", async () => {
    vi.mocked(metadataRefreshApi.getPendingForAudiobook).mockResolvedValue({
      audiobookId: 42,
      fetchedAt: "2026-09-01T10:00:00Z",
      sourceName: "Goodreads",
      sourceUrl: "https://example.com/book",
      payload: {
        url: "https://example.com/book",
        source: "Goodreads",
        authors: ["Brandon Sanderson"],
        narrators: [],
        bookName: "The Way of Kings",
        genres: ["Epic Fantasy"],
      },
    });

    renderWithProviders("/library/book/42/edit");

    // The book initially carries two narrators.
    expect(await screen.findByText("Michael Kramer")).toBeInTheDocument();

    const reviewBtn = screen.getByRole("button", { name: /review changes/i });
    fireEvent.click(reviewBtn);
    const applyBtn = await screen.findByRole("button", { name: /apply all/i });
    fireEvent.click(applyBtn);

    // The auto-submitted apply save must carry the cleared narrators, not the stale two.
    await waitFor(() => {
      expect(audiobookApi.updateBook).toHaveBeenCalledWith(
        42,
        expect.objectContaining({ narrators: [] }),
      );
    });
  });

  it("warns about series-part conflicts via normal anchor links to the conflicting books", async () => {
    vi.mocked(audiobookApi.getSeriesPartConflicts).mockResolvedValue({
      conflicts: [{ audiobookId: 99, bookName: "Words of Radiance", seriesPart: "2" }],
      truncated: false,
    });

    renderWithProviders("/library/book/42/edit");

    // The edit form's series + part load from the book, so the advisory check runs.
    await waitFor(() => {
      expect(audiobookApi.getSeriesPartConflicts).toHaveBeenCalledWith(
        42,
        "The Stormlight Archive",
        "1",
        [],
      );
    });

    expect(
      await screen.findByText(/another book already uses this series part/i),
    ).toBeInTheDocument();
    const conflictLink = screen.getByRole("link", { name: /Words of Radiance/i });
    expect(conflictLink.getAttribute("href")).toBe("/library/book/99");
    expect(conflictLink.getAttribute("target")).toBe("_blank");
    expect(conflictLink.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText(/saving is still allowed/i)).toBeInTheDocument();
  });

  it("uses the server-backed entry status for author and series indicators", async () => {
    renderWithProviders("/library/book/42/edit");

    const author = await screen.findByText("Brandon Sanderson");
    expect(author).toBeInTheDocument();

    await waitFor(() => {
      expect(similarValuesApi.getEntryStatus).toHaveBeenCalledWith(
        "author",
        "Brandon Sanderson",
        3,
      );
    });
    await waitFor(() => {
      expect(similarValuesApi.getEntryStatus).toHaveBeenCalledWith(
        "series",
        "The Stormlight Archive",
        3,
      );
    });
  });

  // ---- Search Online Metadata from the view page (item 2) ----

  it("Search Online Metadata on the view page is a real link that opens the edit route and auto-opens the search dialog", async () => {
    const { router } = renderWithProviders();

    const searchLink = await screen.findByRole("link", { name: /search online metadata/i });
    expect(searchLink).toHaveAttribute("href", "/library/book/42/edit?openSearch=true");
    fireEvent.click(searchLink);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library/book/42/edit");
    });
    expect(router.state.location.search).toEqual({ openSearch: true });

    // The freshly-mounted edit form opens the search dialog itself, without another click.
    expect(
      await screen.findByPlaceholderText("Search title, author, or paste URL..."),
    ).toBeInTheDocument();
  });

  it("returns to the view page once a search-result apply auto-saves (the default, toggle left off)", async () => {
    vi.mocked(metadataSearchApi.searchMultiple).mockResolvedValue({
      results: [
        {
          url: "https://audible.com/pd/B09KDG66KL",
          cleanUrl: "https://audible.com/pd/B09KDG66KL",
          source: "Audible",
          bookName: "Words of Radiance",
          authors: [{ name: "Brandon Sanderson" }],
          narrators: [],
          series: [],
          genres: [],
        },
      ],
      sourceStatuses: [],
    });
    // The result has no description, so choosing it fetches the full details first.
    vi.mocked(metadataSearchApi.getBookDetails).mockRejectedValue(new Error("no details"));

    const { router } = renderWithProviders("/library/book/42/edit?openSearch=true");

    const searchInput = await screen.findByPlaceholderText("Search title, author, or paste URL...");
    fireEvent.change(searchInput, { target: { value: "Words" } });
    fireEvent.submit(searchInput.closest("form")!);

    const applyButton = await screen.findByRole("button", { name: "Apply" });
    fireEvent.click(applyButton);
    // Toggle left at its default (off): applying saves immediately.
    const applyAllButton = await screen.findByRole("button", { name: "Apply & Save All" });
    fireEvent.click(applyAllButton);

    await waitFor(() => {
      expect(audiobookApi.updateBook).toHaveBeenCalledWith(
        42,
        expect.objectContaining({ bookName: "Words of Radiance" }),
      );
    });

    const handlerFor = (event: string) => {
      const call = mockSignalRValue.on.mock.calls.find(([name]) => name === event);
      expect(call, `a ${event} handler was registered`).toBeDefined();
      return call![1] as (data: never) => void;
    };
    handlerFor(SignalREvents.AudiobookSaveComplete)({ audiobookId: 42 } as never);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library/book/42");
    });
  });

  it("stays on the edit page after a search-result apply when the don't-save-automatically toggle is checked", async () => {
    vi.mocked(metadataSearchApi.searchMultiple).mockResolvedValue({
      results: [
        {
          url: "https://audible.com/pd/B09KDG66KL",
          cleanUrl: "https://audible.com/pd/B09KDG66KL",
          source: "Audible",
          bookName: "Words of Radiance",
          authors: [{ name: "Brandon Sanderson" }],
          narrators: [],
          series: [],
          genres: [],
        },
      ],
      sourceStatuses: [],
    });
    // The result has no description, so choosing it fetches the full details first.
    vi.mocked(metadataSearchApi.getBookDetails).mockRejectedValue(new Error("no details"));

    const { router } = renderWithProviders("/library/book/42/edit?openSearch=true");

    const searchInput = await screen.findByPlaceholderText("Search title, author, or paste URL...");
    fireEvent.change(searchInput, { target: { value: "Words" } });
    fireEvent.submit(searchInput.closest("form")!);

    const applyButton = await screen.findByRole("button", { name: "Apply" });
    fireEvent.click(applyButton);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Don't save automatically" }));
    const applyAllButton = await screen.findByRole("button", { name: "Apply All" });
    fireEvent.click(applyAllButton);

    // Nothing saved yet, so nothing should route back to the view page.
    expect(audiobookApi.updateBook).not.toHaveBeenCalled();

    const handlerFor = (event: string) => {
      const call = mockSignalRValue.on.mock.calls.find(([name]) => name === event);
      expect(call, `a ${event} handler was registered`).toBeDefined();
      return call![1] as (data: never) => void;
    };
    // Even if some unrelated save for this book completes, this flow never armed the
    // return-to-view marker.
    handlerFor(SignalREvents.AudiobookSaveComplete)({ audiobookId: 42 } as never);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library/book/42/edit");
    });
  });

  // ---- Unsaved-changes indicator and navigation guard (item 3) ----

  it("shows no unsaved-changes indicator on a freshly-opened edit page", async () => {
    renderWithProviders("/library/book/42/edit");
    await screen.findByDisplayValue("The Way of Kings");

    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("shows an unsaved-changes indicator near Done once the edit form is dirty", async () => {
    renderWithProviders("/library/book/42/edit");

    const titleInput = await screen.findByDisplayValue("The Way of Kings");
    fireEvent.change(titleInput, { target: { value: "The Way of Kings (revised)" } });

    // Two indicators are expected (BookEditForm's own, and BookDetail's next to Done) - both
    // read "Unsaved changes", so this just confirms at least one rendered.
    expect(await screen.findAllByText("Unsaved changes")).not.toHaveLength(0);
  });

  it("blocks in-app navigation away from unsaved changes and lets the user stay", async () => {
    const { router } = renderWithProviders("/library/book/42/edit");

    const titleInput = await screen.findByDisplayValue("The Way of Kings");
    fireEvent.change(titleInput, { target: { value: "The Way of Kings (revised)" } });
    await screen.findAllByText("Unsaved changes");

    const backLink = screen.getByRole("link", { name: /back to library/i });
    fireEvent.click(backLink);

    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /stay on this page/i }));

    await waitFor(() => {
      expect(screen.queryByText("Discard unsaved changes?")).not.toBeInTheDocument();
    });
    // Still on the edit page - the navigation was cancelled, not just the dialog closed.
    expect(router.state.location.pathname).toBe("/library/book/42/edit");
    expect(screen.getByDisplayValue("The Way of Kings (revised)")).toBeInTheDocument();
  });

  it("blocks in-app navigation away from unsaved changes and lets the user leave", async () => {
    const { router } = renderWithProviders("/library/book/42/edit");

    const titleInput = await screen.findByDisplayValue("The Way of Kings");
    fireEvent.change(titleInput, { target: { value: "The Way of Kings (revised)" } });
    await screen.findAllByText("Unsaved changes");

    const backLink = screen.getByRole("link", { name: /back to library/i });
    fireEvent.click(backLink);

    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /leave without saving/i }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library");
    });
  });

  it("does not block navigation away when the edit form has no unsaved changes", async () => {
    const { router } = renderWithProviders("/library/book/42/edit");
    await screen.findByDisplayValue("The Way of Kings");

    const backLink = screen.getByRole("link", { name: /back to library/i });
    fireEvent.click(backLink);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library");
    });
    expect(screen.queryByText("Discard unsaved changes?")).not.toBeInTheDocument();
  });

  // Regression test: deleting a book with unsaved edits used to navigate through the same
  // blocker as any other in-app navigation - by the time it fired, the file (and the unsaved
  // edits with it) was already gone, so "Discard unsaved changes?" appeared for a book that no
  // longer existed, and "Stay on this page" stranded the user editing it. The delete navigation
  // must bypass the blocker instead.
  it("navigates straight to the library after deleting a book with unsaved edits, without the discard-changes prompt", async () => {
    const { router } = renderWithProviders("/library/book/42/edit");

    const titleInput = await screen.findByDisplayValue("The Way of Kings");
    fireEvent.change(titleInput, { target: { value: "The Way of Kings (revised)" } });
    await screen.findAllByText("Unsaved changes");

    const deleteTrigger = screen.getByRole("button", { name: /delete audiobook/i });
    fireEvent.click(deleteTrigger);
    expect(await screen.findByText(/removes the audiobook directory/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /delete permanently/i }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library");
    });
    expect(screen.queryByText("Discard unsaved changes?")).not.toBeInTheDocument();
  });

  // Regression test, same class as the delete-button fix above: resolving a consistency issue
  // can also delete the audiobook record (actionTaken === "audiobook_deleted"), and that resolve
  // control is edit-mode-only - so a dirty form can be present when it navigates away. That
  // navigation must bypass the blocker too, or it collides the same way the delete button did.
  it("navigates straight to the library after a consistency resolve deletes the book, even with unsaved edits", async () => {
    const { consistencyApi } = await import("@/services/api");
    vi.mocked(consistencyApi.getIssuesByAudiobook).mockResolvedValue([
      {
        id: 101,
        audiobookId: 42,
        bookName: "The Way of Kings",
        authors: ["Brandon Sanderson"],
        issueType: "OrphanRecord",
        description: "No file found for this record",
        expectedValue: null,
        actualValue: null,
        detectedAt: "2026-09-01T10:00:00Z",
      },
    ]);
    vi.mocked(consistencyApi.resolveIssue).mockResolvedValue({
      issueId: 101,
      issueType: "OrphanRecord",
      actionTaken: "audiobook_deleted",
      message: "Orphan record removed.",
    });

    const { router } = renderWithProviders("/library/book/42/edit");

    const titleInput = await screen.findByDisplayValue("The Way of Kings");
    fireEvent.change(titleInput, { target: { value: "The Way of Kings (revised)" } });
    await screen.findAllByText("Unsaved changes");

    const resolveBtn = screen.getByRole("button", { name: /resolve/i });
    fireEvent.click(resolveBtn);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/library");
    });
    expect(screen.queryByText("Discard unsaved changes?")).not.toBeInTheDocument();
  });
});
