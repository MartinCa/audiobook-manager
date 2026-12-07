import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRouter, createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { routeTree } from "@/routeTree.gen";
import { SignalRContext } from "@/context/SignalRContext";
import { ThemeProvider } from "@/components/theme-provider";

vi.mock("@/services/api", () => ({
  browseApi: {
    getAudiobooks: vi.fn(),
    searchAudiobooks: vi.fn(),
    getCoverUrl: vi.fn((id: number) => `/api/browse/audiobooks/${id}/cover`),
    getFileUrl: vi.fn((id: number) => `/api/browse/audiobooks/${id}/file`),
    getCoverThumbnailUrl: vi.fn((id: number) => `/api/browse/audiobooks/${id}/cover?size=128`),
    getAuthors: vi.fn().mockResolvedValue([]),
    getAudiobookDetail: vi.fn(),
    getFilterOptions: vi.fn().mockResolvedValue({ sources: [], genres: [], languages: [] }),
  },
  consistencyApi: {
    getIssues: vi.fn().mockResolvedValue({ items: [], totalCount: 0 }),
    // The library list reads the per-audiobook summary now rather than every issue.
    getIssueSummary: vi.fn().mockResolvedValue({}),
    getIssuesByAudiobook: vi.fn().mockResolvedValue([]),
    getConsistencyStatus: vi.fn().mockResolvedValue({ isRunning: false }),
  },
  libraryApi: {
    getScanStatus: vi.fn().mockResolvedValue({ isRunning: false }),
  },
  operationsApi: {
    getStatus: vi.fn().mockResolvedValue({ isRunning: false }),
  },
  seriesApi: {
    getAllSeries: vi.fn().mockResolvedValue([]),
  },
  audiobookApi: {
    updateBook: vi.fn(),
    deleteAudiobook: vi.fn(),
    checkTargetPath: vi.fn().mockResolvedValue({ exists: false, targetPath: "/library/Book.m4b" }),
    generateNewPath: vi.fn().mockResolvedValue("Author/Book/Book.m4b"),
  },
  filesApi: {
    getCoverUrl: vi.fn((path: string) => `/api/files/cover?path=${encodeURIComponent(path)}`),
    getDirectoryContents: vi.fn().mockResolvedValue([]),
    deleteBook: vi.fn(),
  },
  filterPresetsApi: {
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  },
  settingsApi: {
    getLanguages: vi.fn().mockResolvedValue({ languages: [] }),
    // The library list's own historical page size (20) - mocked so usePageSize resolves to it
    // rather than falling back to the shared 50-row PAGE_SIZE while this query goes unmocked/
    // errors.
    getLibrarySettings: vi.fn().mockResolvedValue({ defaultPageSize: 20 }),
  },
  similarValuesApi: {
    getAutocomplete: vi.fn().mockResolvedValue([]),
  },
  metadataRefreshApi: {
    refreshAudiobook: vi.fn(),
    startBulkRefresh: vi.fn().mockResolvedValue(undefined),
    getPendingPage: vi.fn(),
    getPendingSummary: vi.fn().mockResolvedValue([]),
    getPendingForAudiobook: vi.fn(),
    dismissPending: vi.fn().mockResolvedValue(undefined),
  },
}));

import { browseApi, filterPresetsApi, metadataRefreshApi } from "@/services/api";
import type { ManagedAudiobook } from "@/types/ManagedAudiobook";
import type { AudiobookDetail } from "@/types/AudiobookDetail";

describe("BookLibrary", () => {
  let queryClient: QueryClient;

  const mockSignalRValue = {
    connection: null,
    isConnected: false,
    on: vi.fn(),
    off: vi.fn(),
    onReconnected: vi.fn(),
    offReconnected: vi.fn(),
  };

  const sampleBooks: ManagedAudiobook[] = [
    {
      id: 1,
      bookName: "The Way of Kings",
      year: 2010,
      authors: ["Brandon Sanderson"],
      series: "The Stormlight Archive",
      seriesPart: "1",
      narrators: ["Michael Kramer", "Kate Reading"],
      genres: ["Fantasy"],
      durationInSeconds: 164000,
      coverFilePath: "/covers/1.jpg",
      isMatched: false,
      matchedSourceName: null,
    },
    {
      id: 2,
      bookName: "Words of Radiance",
      year: 2014,
      authors: ["Brandon Sanderson"],
      series: "The Stormlight Archive",
      seriesPart: "2",
      narrators: ["Michael Kramer", "Kate Reading"],
      genres: ["Fantasy"],
      durationInSeconds: 170000,
      coverFilePath: "/covers/2.jpg",
      isMatched: false,
      matchedSourceName: null,
    },
  ];

  const sampleDetail: AudiobookDetail = {
    id: 1,
    bookName: "The Way of Kings",
    subtitle: null,
    series: "The Stormlight Archive",
    seriesPart: "1",
    year: 2010,
    authors: ["Brandon Sanderson"],
    narrators: ["Michael Kramer", "Kate Reading"],
    genres: ["Fantasy"],
    description: "Sample",
    copyright: null,
    publisher: "Tor",
    language: "eng",
    rating: "4.8",
    asin: "B123",
    www: "https://example.com",
    filePath: "/path/book.m4b",
    fileName: "book.m4b",
    sizeInBytes: 1000,
    durationInSeconds: 164000,
    coverFilePath: "/covers/1.jpg",
    authorRefs: [{ id: 1, name: "Brandon Sanderson" }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.mocked(browseApi.getAudiobooks).mockResolvedValue({
      items: sampleBooks,
      count: sampleBooks.length,
      total: sampleBooks.length,
    });
    vi.mocked(browseApi.searchAudiobooks).mockResolvedValue({
      items: [sampleBooks[0]!],
      count: 1,
      total: 1,
    });
  });

  function renderWithRouter(initialEntry = "/library") {
    const history = createMemoryHistory({ initialEntries: [initialEntry] });
    const router = createRouter({
      routeTree,
      history,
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

    return { ...result, router, history };
  }

  it("loads and displays all audiobooks by default", async () => {
    renderWithRouter();

    expect(await screen.findByText("The Way of Kings")).toBeInTheDocument();
    expect(screen.getByText("Words of Radiance")).toBeInTheDocument();
    expect(browseApi.getAudiobooks).toHaveBeenCalledWith(20, 0, {}, {});
  });

  it("shows a pending-refresh badge for books with a stored snapshot", async () => {
    vi.mocked(metadataRefreshApi.getPendingSummary).mockResolvedValue([1]);

    renderWithRouter();

    // The summary is folded into the list query, so the badge appears on the matching row only.
    expect(await screen.findByText("Pending refresh")).toBeInTheDocument();
    expect(screen.getByText("The Way of Kings").closest("div")!.textContent).toContain(
      "Pending refresh",
    );
    expect(screen.getByText("Words of Radiance").closest("div")!.textContent).not.toContain(
      "Pending refresh",
    );
  });

  it("fits the whole cover inside the thumbnail without cropping", async () => {
    renderWithRouter();

    const img = await screen.findByAltText<HTMLImageElement>("The Way of Kings");
    expect(img).toHaveClass("object-contain");
  });

  it("populates search query and loads search results when initial route has q param", async () => {
    renderWithRouter("/library?q=Kings");

    const input = await screen.findByPlaceholderText(/Search title, author/i);
    expect(input).toHaveValue("Kings");

    expect(await screen.findByText("The Way of Kings")).toBeInTheDocument();
    expect(browseApi.searchAudiobooks).toHaveBeenCalledWith("Kings", 20, 0, {}, {});
  });

  it("updates URL search query when user types in search input", async () => {
    const user = userEvent.setup();
    const { router } = renderWithRouter();

    const input = await screen.findByPlaceholderText(/Search title, author/i);
    await user.type(input, "Kings");

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ q: "Kings" });
    });

    await waitFor(() => {
      expect(browseApi.searchAudiobooks).toHaveBeenCalledWith("Kings", 20, 0, {}, {});
    });
  });

  it("preserves trailing spaces in search input while typing", async () => {
    const user = userEvent.setup();
    const { router } = renderWithRouter();

    const input = await screen.findByPlaceholderText(/Search title, author/i);
    await user.type(input, "Brandon ");

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ q: "Brandon" });
    });

    expect(input).toHaveValue("Brandon ");
  });

  it("returns to the library list through the stable Back to Library link", async () => {
    vi.mocked(browseApi.getAudiobookDetail).mockResolvedValue(sampleDetail);

    const { router } = renderWithRouter("/library?q=Kings");

    expect(await screen.findByText("The Way of Kings")).toBeInTheDocument();

    // Click book row to navigate to book detail
    const bookLink = screen.getByRole("link", { name: /The Way of Kings/i });
    expect(bookLink).toHaveAttribute("href", "/library/book/1");
    expect(bookLink).not.toHaveAttribute("target");
    fireEvent.click(bookLink);

    // Expect to be on the read-only book detail page with book details loaded.
    expect(await screen.findByText(/Brandon Sanderson — The Way of Kings/)).toBeInTheDocument();
    expect(screen.queryByDisplayValue("The Way of Kings")).not.toBeInTheDocument();

    // Back to Library is a real link with a stable href (not history-dependent), so it lands on
    // the library list root rather than replaying the previous URL.
    const backBtn = await screen.findByRole("link", { name: /back to library/i });
    expect(backBtn.tagName).toBe("A");
    expect(backBtn).toHaveAttribute("href", "/library");
    fireEvent.click(backBtn);

    await waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
    // The full list renders and the search input is cleared along with the dropped query.
    expect(await screen.findByText("The Way of Kings")).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Search title, author/i)).toHaveValue("");
  });

  it("clears search input and removes query parameter when clear button is clicked", async () => {
    const { router } = renderWithRouter("/library?q=Kings");

    const clearBtn = await screen.findByRole("button", { name: /clear search/i });
    fireEvent.click(clearBtn);

    const input = await screen.findByPlaceholderText(/Search title, author/i);
    expect(input).toHaveValue("");
    expect(router.state.location.search).toEqual({});
  });

  it("places the Books/Series/Authors/Releases tabs before the page heading", async () => {
    renderWithRouter();

    expect(await screen.findByText("The Way of Kings")).toBeInTheDocument();

    const tabsList = screen.getByRole("tablist");
    const heading = screen.getByRole("heading", { name: "Library Audiobooks" });

    // The four tab triggers prove the tablist is the Books/Series/Authors/Releases switcher, not
    // some other tab widget.
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(tabsList.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );
  });

  it("renders the Discovered Files link only in the nav bar", async () => {
    renderWithRouter();

    expect(await screen.findByText("The Way of Kings")).toBeInTheDocument();

    // One match for the nav-bar link; the page-level "Discovered Files" button was removed.
    expect(screen.getAllByText("Discovered Files")).toHaveLength(1);
  });

  it("renders no page-level Tools menu next to the nav dropdown", async () => {
    renderWithRouter();

    expect(await screen.findByText("The Way of Kings")).toBeInTheDocument();

    // The single Tools trigger left on the page belongs to the nav bar; BookLibrary's own
    // LibraryToolsMenu was removed.
    expect(screen.getAllByRole("button", { name: /tools/i })).toHaveLength(1);
  });

  it("tracks row selection and reflects it in the select-all checkbox", async () => {
    renderWithRouter();
    await screen.findByText("The Way of Kings");

    const selectAll = screen.getByRole("checkbox", { name: "Select page" });
    expect(selectAll).toHaveAttribute("aria-checked", "false");

    // Click the two rows' checkboxes: some (but not all) rows picked -> indeterminate.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select The Way of Kings" }));
    expect(selectAll).toHaveAttribute("aria-checked", "mixed");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Words of Radiance" }));
    expect(selectAll).toHaveAttribute("aria-checked", "true");

    // Deselect one row: back to the mixed state.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select The Way of Kings" }));
    expect(selectAll).toHaveAttribute("aria-checked", "mixed");

    // Deselect the remaining row: page fully cleared.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Words of Radiance" }));
    expect(selectAll).toHaveAttribute("aria-checked", "false");
  });

  it("selects and clears the whole page through the select-all checkbox", async () => {
    renderWithRouter();
    await screen.findByText("The Way of Kings");

    fireEvent.click(screen.getByRole("checkbox", { name: "Select page" }));
    expect(screen.getByRole("checkbox", { name: "Select The Way of Kings" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("checkbox", { name: "Select Words of Radiance" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "Select page" }));
    expect(screen.getByRole("checkbox", { name: "Select The Way of Kings" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("keeps the selection when moving to the next page", async () => {
    vi.mocked(browseApi.getAudiobooks).mockResolvedValue({
      items: sampleBooks,
      count: 2,
      total: 40,
    });
    renderWithRouter();
    await screen.findByText("The Way of Kings");

    fireEvent.click(screen.getByRole("checkbox", { name: "Select The Way of Kings" }));

    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(browseApi.getAudiobooks).toHaveBeenCalledWith(20, 20, {}, {});
    });

    // The pick survived the page change: book 1's row (rendered again on this mocked page) is
    // still checked, and the new page's select-all reflects a single picked row.
    expect(
      await screen.findByRole("checkbox", { name: "Select The Way of Kings" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("checkbox", { name: "Select page" })).toHaveAttribute(
      "aria-checked",
      "mixed",
    );
  });

  // Bug 7: the duration filter is entered/displayed in minutes but the underlying filter/URL
  // state (and the backend's minDurationInSeconds/maxDurationInSeconds query params) stay in
  // seconds - the UI is the only thing that changed.
  it("converts a typed duration filter from minutes to seconds before sending it to the server", async () => {
    renderWithRouter();
    await screen.findByText("The Way of Kings");

    fireEvent.click(screen.getByRole("button", { name: /Filters/ }));
    fireEvent.change(screen.getByLabelText("Duration (minutes) minimum"), {
      target: { value: "10" },
    });

    await waitFor(() => {
      expect(browseApi.getAudiobooks).toHaveBeenLastCalledWith(
        20,
        0,
        {
          minDurationInSeconds: 600,
        },
        {},
      );
    });
  });

  it("displays a duration filter stored in seconds converted back to minutes", async () => {
    const { router } = renderWithRouter();
    await screen.findByText("The Way of Kings");

    // Navigate through the router's own search API (rather than guessing the query-string
    // encoding) so this exercises exactly what Route.useSearch() decodes.
    await router.navigate({ to: "/library", search: { minDurationInSeconds: 600 } });

    fireEvent.click(screen.getByRole("button", { name: /Filters/ }));

    expect(screen.getByLabelText("Duration (minutes) minimum")).toHaveValue(10);
  });

  it("sends a typed last-refreshed filter to the server", async () => {
    renderWithRouter();
    await screen.findByText("The Way of Kings");

    fireEvent.click(screen.getByRole("button", { name: /Filters/ }));
    fireEvent.change(screen.getByLabelText("Last refreshed after"), {
      target: { value: "2026-01-15T10:30" },
    });

    await waitFor(() => {
      expect(browseApi.getAudiobooks).toHaveBeenLastCalledWith(
        20,
        0,
        {
          refreshedAfter: new Date("2026-01-15T10:30").toISOString(),
        },
        {},
      );
    });
  });

  it("restores a last-refreshed filter from the URL's search params", async () => {
    const { router } = renderWithRouter();
    await screen.findByText("The Way of Kings");

    await router.navigate({ to: "/library", search: { neverRefreshed: true } });

    await waitFor(() => {
      expect(browseApi.getAudiobooks).toHaveBeenLastCalledWith(20, 0, { neverRefreshed: true }, {});
    });
  });

  it("upgrades a legacy date-only refreshed bound in the URL to the exact instants it used to mean", async () => {
    const { router } = renderWithRouter();
    await screen.findByText("The Way of Kings");

    await router.navigate({
      to: "/library",
      search: { refreshedAfter: "2024-06-01", refreshedBefore: "2024-06-01" },
    });

    await waitFor(() => {
      expect(browseApi.getAudiobooks).toHaveBeenLastCalledWith(
        20,
        0,
        {
          refreshedAfter: new Date(2024, 5, 1).toISOString(),
          refreshedBefore: new Date(2024, 5, 2).toISOString(),
        },
        {},
      );
    });
  });

  it("shows skeleton loading rows while the library list loads", async () => {
    vi.mocked(browseApi.getAudiobooks).mockImplementation(() => new Promise(() => {}));

    const { container } = renderWithRouter();

    expect(
      await screen.findByRole("status", { name: "Loading library audiobooks..." }),
    ).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  describe("queue status filter and presets", () => {
    const BOOK_QUEUE_STATES = [
      { value: "NotQueued", label: "Not in any queue" },
      { value: "MatchPending", label: "Online match awaiting a pick" },
      { value: "MatchRejected", label: "Online match rejected" },
      { value: "RefreshPending", label: "Refresh awaiting review" },
    ];

    beforeEach(() => {
      vi.mocked(browseApi.getFilterOptions).mockResolvedValue({
        sources: ["Hardcover", "Unsupported"],
        genres: [],
        languages: [],
        bookQueueStates: BOOK_QUEUE_STATES,
        seriesQueueStates: [],
        authorQueueStates: [],
      });
      vi.mocked(filterPresetsApi.list).mockResolvedValue([]);
    });

    it("offers the served Queue status options and sends the chosen one to the server", async () => {
      renderWithRouter();
      await screen.findByText("The Way of Kings");
      fireEvent.click(screen.getByRole("button", { name: /Filters/ }));

      const field = (await screen.findByText("Queue status")).parentElement!;
      fireEvent.click(within(field).getByRole("button"));
      fireEvent.click(
        await screen.findByRole("menuitemcheckbox", { name: "Online match rejected" }),
      );

      await waitFor(() => {
        expect(browseApi.getAudiobooks).toHaveBeenLastCalledWith(
          20,
          0,
          {
            queueStates: ["MatchRejected"],
          },
          {},
        );
      });
    });

    it("does not filter the normal view: with no filter set nothing about the queue is sent", async () => {
      renderWithRouter();

      expect(await screen.findByText("The Way of Kings")).toBeInTheDocument();
      expect(browseApi.getAudiobooks).toHaveBeenCalledWith(20, 0, {}, {});
      expect(screen.getByText("Words of Radiance")).toBeInTheDocument();
    });

    // The use case this exists for: the books with no online source that no bulk search has
    // touched yet, one click after saving the preset once.
    it("applies the 'Unsupported backlog' preset - source none and not in any queue", async () => {
      vi.mocked(filterPresetsApi.list).mockResolvedValue([
        {
          id: 1,
          scope: "books",
          name: "Unsupported backlog",
          filters: { sources: ["Unsupported"], queueStates: ["NotQueued"] },
          updatedAt: "2026-10-09T00:00:00Z",
        },
      ]);
      renderWithRouter();
      await screen.findByText("The Way of Kings");
      fireEvent.click(screen.getByRole("button", { name: /Filters/ }));

      const presetsButton = await screen.findByRole("button", { name: "Apply a preset" });
      await waitFor(() => expect(presetsButton).toBeEnabled());
      fireEvent.click(presetsButton);
      fireEvent.click(await screen.findByRole("menuitemradio", { name: "Unsupported backlog" }));

      await waitFor(() => {
        expect(browseApi.getAudiobooks).toHaveBeenLastCalledWith(
          20,
          0,
          {
            sources: ["Unsupported"],
            queueStates: ["NotQueued"],
          },
          {},
        );
      });
      expect(filterPresetsApi.list).toHaveBeenCalledWith("books");
    });

    it("saves the filters that are set as a named preset", async () => {
      vi.mocked(filterPresetsApi.create).mockResolvedValue({
        id: 9,
        scope: "books",
        name: "Backlog",
        filters: {},
        updatedAt: "2026-10-09T00:00:00Z",
      });
      const sources = encodeURIComponent(JSON.stringify(["Unsupported"]));
      const queueStates = encodeURIComponent(JSON.stringify(["NotQueued"]));
      renderWithRouter(`/library?sources=${sources}&queueStates=${queueStates}&q=Kings`);
      await screen.findByText("The Way of Kings");

      const presetsButton = await screen.findByRole("button", { name: "Apply a preset" });
      await waitFor(() => expect(presetsButton).toBeEnabled());
      fireEvent.click(presetsButton);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Save current filters..." }));
      fireEvent.change(await screen.findByLabelText("Preset name"), {
        target: { value: "Backlog" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save preset" }));

      // The search text (q=Kings) is not part of the preset.
      await waitFor(() =>
        expect(filterPresetsApi.create).toHaveBeenCalledWith("books", "Backlog", {
          sources: ["Unsupported"],
          queueStates: ["NotQueued"],
        }),
      );
    });
  });

  describe("sorting", () => {
    it("sends the sort from the URL to the list and to a search", async () => {
      renderWithRouter("/library?sortBy=year&sortDir=desc");
      await screen.findByText("The Way of Kings");
      expect(browseApi.getAudiobooks).toHaveBeenCalledWith(
        20,
        0,
        {},
        { sortBy: "year", sortDir: "desc" },
      );
    });

    it("sends the sort with a search, replacing relevance", async () => {
      renderWithRouter("/library?q=Kings&sortBy=duration&sortDir=asc");
      await waitFor(() => {
        expect(browseApi.searchAudiobooks).toHaveBeenCalledWith(
          "Kings",
          20,
          0,
          {},
          { sortBy: "duration", sortDir: "asc" },
        );
      });
    });

    it("drops back to the first page and keeps the filters when the sort changes", async () => {
      renderWithRouter("/library?page=2&neverRefreshed=true&sortBy=year&sortDir=desc");
      await waitFor(() => {
        expect(browseApi.getAudiobooks).toHaveBeenLastCalledWith(
          20,
          20,
          { neverRefreshed: true },
          { sortBy: "year", sortDir: "desc" },
        );
      });

      fireEvent.click(screen.getByRole("button", { name: /switch to ascending/ }));

      await waitFor(() => {
        expect(browseApi.getAudiobooks).toHaveBeenLastCalledWith(
          20,
          0,
          { neverRefreshed: true },
          { sortBy: "year", sortDir: "asc" },
        );
      });
    });
  });
});
