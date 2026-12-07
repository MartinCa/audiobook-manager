import { api, getOrUndefined } from "@/lib/api";
import { withCoverVersion } from "@/lib/coverVersion";
import { PAGE_SIZE, TYPEAHEAD_LIMIT } from "@/constants/paging";
import type { Audiobook } from "@/types/Audiobook";
import type { AudiobookDetail } from "@/types/AudiobookDetail";
import type { AuthorDetail } from "@/types/AuthorDetail";
import type { AuthorRefreshPending, AuthorRefreshPendingPage } from "@/types/AuthorRefreshPending";
import type { AuthorSummary } from "@/types/AuthorSummary";
import type { BookFileInfo } from "@/types/BookFileInfo";
import type { BulkEditAudiobooksRequest, BulkEditPreviewResponse } from "@/types/BulkEdit";
import type { PaginatedResult } from "@/types/Common";
import type {
  BookConsistencyIssue,
  ConsistencyIssuePage,
  BookConsistencyResolveResult,
} from "@/types/BookConsistencyIssue";
import type { DiscoveredAudiobookPage } from "@/types/DiscoveredAudiobookPage";
import type { AuthorListFilters, BookListFilters, SeriesListFilters } from "@/types/EntityFilters";
import type { ListSort } from "@/helpers/listSort";
import type { BrowseFilterOptions } from "@/types/BrowseFilterOptions";
import type { FilterPreset, FilterPresetScope } from "@/types/FilterPreset";
import type { EntryStatus } from "@/types/EntryStatus";
import type { FailedOrganizeTask } from "@/types/FailedOrganizeTask";
import type { BookQualifierOptions } from "@/types/BookQualifier";
import type { QualifierIndicators } from "@/types/QualifierIndicator";
import type { MetadataApplyRules, UpdateMetadataApplyRules } from "@/types/MetadataApplyRules";
import type { MetadataChoiceRules, UpdateMetadataChoiceRules } from "@/types/MetadataChoiceRules";
import type { MetadataSourceOrder } from "@/types/MetadataSourceOrder";
import type { LanguageOptions } from "@/types/Language";
import type { LibrarySearchResult, LibrarySeriesHit } from "@/types/LibrarySearchResult";
import type { LibrarySettings, UpdateLibrarySettings } from "@/types/LibrarySettings";
import type { ManagedAudiobook } from "@/types/ManagedAudiobook";
import type {
  DismissSelectedMetadataRefreshResult,
  MetadataRefreshReevaluateResult,
  MetadataRefreshResult,
  PendingMetadataRefresh,
  PendingMetadataRefreshPage,
} from "@/types/MetadataRefresh";
import type { MetadataMultiSourceSearchResult } from "@/types/MetadataMultiSourceSearchResult";
import type { MetadataSearchResult } from "@/types/MetadataSearchResult";
import type { MetadataSearchServiceInfo } from "@/types/MetadataSearchServiceInfo";
import type { AudiobookMissingTagsPage, MissingTagField } from "@/types/MissingTag";
import type { OperationStatus } from "@/types/OperationStatus";
import type { OrphanDirectory, OrphanDirectoryResolveResult } from "@/types/OrphanDirectory";
import type { PendingOnlineMatchPage } from "@/types/PendingOnlineMatch";
import type {
  ApplyMissingBookSelection,
  SeriesBookCandidate,
  SeriesBulkCandidatePage,
  SeriesCounts,
  SeriesDetail,
  SeriesMatchCandidate,
  SeriesOverview,
  SeriesOverviewPage,
} from "@/types/Series";
import type {
  SeriesRefreshApplyRequest,
  SeriesRefreshPending,
  SeriesRefreshPendingPage,
  SeriesRefreshResult,
} from "@/types/SeriesRefresh";
import type { SeriesConsistencyIssuePage } from "@/types/SeriesConsistencyIssue";
import type { AuthorConsistencyIssuePage } from "@/types/AuthorConsistencyIssue";
import type { SeriesMapping, SeriesMappingBase } from "@/types/SeriesMapping";
import type { SeriesPartConflictCheck } from "@/types/SeriesPartConflict";
import type { ScheduledTask } from "@/types/ScheduledTask";
import type { SimilarValueGroupsPage, IgnoredSimilarValuePair } from "@/types/SimilarValue";
import type { SystemInfo } from "@/types/SystemInfo";
import type { TargetPathCheckResult } from "@/types/TargetPathCheck";
import type { TagMismatchField } from "@/types/TagMismatchField";
import type {
  AuthorFollowStatus,
  AuthorMatchCandidate,
  AuthorMatchStatus,
  SeriesFollowStatus,
  UpcomingRelease,
} from "@/types/UpcomingRelease";
import type { AuthorRefreshResult } from "@/types/AuthorDetail";
import type { DismissRosterUpcomingRelease } from "@/types/UpcomingRelease";
import type { ApplyUrlCleanupResult, UrlCleanupPage } from "@/types/UrlCleanup";

export function toAudiobookDto(data: Audiobook) {
  return {
    authors: data.authors.map((a) => a.name),
    // The whole state, not a patch: a save without it clears the book's main author.
    mainAuthor: data.mainAuthor,
    narrators: data.narrators.map((n) => n.name),
    bookName: data.bookName,
    subtitle: data.subtitle,
    splitTitleOnColon: data.splitTitleOnColon ?? false,
    series: data.series,
    seriesPart: data.seriesPart,
    additionalSeries: data.additionalSeries,
    qualifiers: data.qualifiers ?? [],
    year: data.year,
    genres: data.genres,
    description: data.description,
    copyright: data.copyright,
    publisher: data.publisher,
    language: data.language,
    rating: data.rating,
    asin: data.asin,
    www: data.www,
    cover: data.cover,
    filePath: data.fileInfo?.fullPath,
    fileName: data.fileInfo?.fileName,
    sizeInBytes: data.fileInfo?.sizeInBytes ?? 0,
    replaceExisting: data.replaceExisting ?? false,
    metadataAppliedFromSearch: data.metadataAppliedFromSearch ?? false,
  };
}

export function toPathPreviewDto(data: Audiobook) {
  return {
    authors: data.authors.map((a) => a.name),
    // Read by GenerateRelativeAudiobookPath when the library setting puts only the main author in
    // the folder name; without it the preview and target-collision check build the path of a book
    // with no main author.
    mainAuthor: data.mainAuthor,
    // Read by GenerateRelativeAudiobookPath when the library setting puts the narrator in the
    // folder name; without it the check-target-path / generate-path endpoints build the path of
    // a narrator-less book and miss a collision at the real target.
    narrators: data.narrators.map((n) => n.name),
    bookName: data.bookName,
    series: data.series,
    seriesPart: data.seriesPart,
    qualifiers: data.qualifiers ?? [],
    year: data.year,
    filePath: data.fileInfo?.fullPath,
    fileName: data.fileInfo?.fileName,
    sizeInBytes: data.fileInfo?.sizeInBytes ?? 0,
    replaceExisting: data.replaceExisting ?? false,
  };
}

// Untagged & Queue
export const untaggedApi = {
  getUntagged: (limit = 20, offset = 0) =>
    api.get<PaginatedResult<BookFileInfo>>("/untagged", {
      query: { limit, offset },
    }),
};

export const queueApi = {
  getQueuedBooks: () => api.get<string[]>("/queue/books"),

  getFailedTasks: () => api.get<FailedOrganizeTask[]>("/queue/failed"),

  deleteFailedTask: (originalFileLocation: string) =>
    api.delete<void>("/queue/failed", { query: { originalFileLocation } }),

  retryFailedTask: (originalFileLocation: string) =>
    api.post<void>("/queue/failed/retry", undefined, { query: { originalFileLocation } }),
};

// Audiobook Operations
export const audiobookApi = {
  parseBookDetails: (path: string) => api.post<Audiobook>("/audiobook/details", { path }),

  organizeBook: (data: Audiobook) => api.post<string>("/audiobook/organize", toAudiobookDto(data)),

  generateNewPath: (data: Audiobook) =>
    api.post<string>("/audiobook/generate_path", toPathPreviewDto(data)),

  checkTargetPath: (data: Audiobook) =>
    api.post<TargetPathCheckResult>("/audiobook/check_target_path", toPathPreviewDto(data)),

  updateBook: (id: number, data: Audiobook) =>
    api.put<void>(`/audiobook/${id}`, toAudiobookDto(data)),

  deleteAudiobook: (id: number) => api.delete<void>(`/audiobook/${id}`),

  getSaveStatus: (id: number) =>
    api.get<{ audiobookId: number; isSaving: boolean }>(`/audiobook/${id}/save-status`),

  /**
   * Advisory series-part conflict check for the edit form. Server-backed and bounded: it returns
   * the other books (current excluded) already carrying the (series, series part) combination,
   * compared with the same part-equivalence the series reconciliation uses, plus a truncation
   * flag when the bounded response does not carry all genuine conflicts. Never blocks a save.
   * Only books with the same qualifier set conflict (a dramatized Book 2 and a regular Book 2 are
   * different editions), so the qualifiers being saved travel with the query.
   */
  getSeriesPartConflicts: (
    id: number,
    series: string,
    seriesPart: string,
    qualifiers: readonly string[] = [],
  ) =>
    api.get<SeriesPartConflictCheck>(`/audiobook/${id}/series-part-conflicts`, {
      query: { series, seriesPart, qualifiers },
    }),
};

// Bulk selection (multi-select in the book lists)
export const bulkEditApi = {
  // Bounded by the backend's MaxBulkSelection=100; ids come from the user's explicit selection.
  preview: (audiobookIds: number[]) =>
    api.post<BulkEditPreviewResponse>("/audiobook/bulk-edit/preview", { audiobookIds }),

  apply: (audiobookIds: number[], changes: BulkEditAudiobooksRequest) =>
    api.post<void>("/audiobook/bulk-edit", { ...changes, audiobookIds }),
};

// Browse & Search
export const browseApi = {
  // sort (sortBy/sortDir) is kept apart from filters: it is not a filter, so it stays out of
  // filter presets and the active-filter count. Omitted means the list's default order (for a
  // search, relevance).
  getAudiobooks: (limit = 20, offset = 0, filters: BookListFilters = {}, sort: ListSort = {}) =>
    api.get<PaginatedResult<ManagedAudiobook>>("/browse/audiobooks", {
      query: { limit, offset, ...filters, ...sort },
    }),

  searchAudiobooks: (
    q: string,
    limit = 20,
    offset = 0,
    filters: BookListFilters = {},
    sort: ListSort = {},
  ) =>
    api.get<PaginatedResult<ManagedAudiobook>>("/browse/audiobooks/search", {
      query: { q, limit, offset, ...filters, ...sort },
    }),

  // Whichever scrapers are actually registered (see AudiobookManager.Scraping.DependencyInjection)
  // plus genres/languages actually present in the library - so the book/author/series source
  // filter dropdowns, and the book list's genre/language filters, never offer a value this
  // deployment/library cannot produce.
  getFilterOptions: () => api.get<BrowseFilterOptions>("/browse/filter-options"),

  searchLibrary: (q: string, limit = TYPEAHEAD_LIMIT) =>
    api.get<LibrarySearchResult>("/browse/library-search", {
      query: { q, limit },
    }),

  searchAuthors: (q: string, limit = 20, offset = 0) =>
    api.get<PaginatedResult<AuthorSummary>>("/browse/authors/search", {
      query: { q, limit, offset },
    }),

  searchSeries: (q: string, limit = 20, offset = 0) =>
    api.get<PaginatedResult<LibrarySeriesHit>>("/browse/series/search", {
      query: { q, limit, offset },
    }),

  // Paged server-side (bounded-list invariant): the unpaged version returned every author in the
  // library and the page rendered them all into the DOM. q is the server-side, accent-insensitive
  // filter.
  getAuthorPage: (
    limit: number = PAGE_SIZE,
    offset = 0,
    q?: string,
    filters: AuthorListFilters = {},
    sort: ListSort = {},
  ) =>
    api.get<PaginatedResult<AuthorSummary>>("/browse/authors", {
      query: { limit, offset, q: q || undefined, ...filters, ...sort },
    }),

  // The three sections are paged server-side: an author owning hundreds of series/books used
  // to have them all sent and rendered. Pass each section's own limit/offset. The missing-series
  // section is opt-in (includeMissingSeries=true) - the backend only pays for its reconciliation
  // pass when asked, and leaves it null otherwise.
  //
  // standaloneSearch/standaloneFilters (Bug 8 unification): the same text search and
  // BookSummaryFilter fields getAudiobooks/searchAudiobooks accept, scoped to the standalone
  // (non-series) section only.
  getAuthorDetail: (
    authorId: number,
    params: {
      seriesLimit?: number;
      seriesOffset?: number;
      standaloneLimit?: number;
      standaloneOffset?: number;
      includeMissingSeries?: boolean;
      missingSeriesLimit?: number;
      missingSeriesOffset?: number;
      standaloneSearch?: string;
      standaloneFilters?: BookListFilters;
    } = {},
  ) =>
    api.get<AuthorDetail>(`/browse/authors/${authorId}`, {
      query: {
        seriesLimit: params.seriesLimit,
        seriesOffset: params.seriesOffset,
        standaloneLimit: params.standaloneLimit,
        standaloneOffset: params.standaloneOffset,
        includeMissingSeries: params.includeMissingSeries,
        missingSeriesLimit: params.missingSeriesLimit,
        missingSeriesOffset: params.missingSeriesOffset,
        q: params.standaloneSearch || undefined,
        ...params.standaloneFilters,
      },
    }),

  getAudiobookDetail: (id: number) => api.get<AudiobookDetail>(`/browse/audiobooks/${id}`),

  getCoverUrl: (id: number) => withCoverVersion(`/api/browse/audiobooks/${id}/cover`),

  // The book's m4b as a download (a plain GET the browser follows; never cached by the server).
  getFileUrl: (id: number) => `/api/browse/audiobooks/${id}/file`,

  // A small downscaled JPEG, generated by the server on first request and cached. For list rows,
  // which show the cover at a few dozen pixels: the original can be megabytes. The size must be
  // one the backend allows (CoverThumbnailService.Sizes); 128 covers a 48px box at 2-3x density.
  //
  // `version` is the cover file's modified time as the list reported it (`coverVersion`). With it
  // the URL changes exactly when the cover does, so the server lets the browser keep the image for
  // a year with no revalidation, and the session-wide `withCoverVersion` bump is not needed (a
  // refetched list carries the new version). Without it the URL is revalidated on every use.
  getCoverThumbnailUrl: (id: number, size: 64 | 128 | 256 = 128, version?: number | null) =>
    version != null
      ? `/api/browse/audiobooks/${id}/cover?size=${size}&cv=${version}`
      : withCoverVersion(`/api/browse/audiobooks/${id}/cover?size=${size}`),

  getSeriesBooks: (seriesName: string, authorId?: number) =>
    api.get<ManagedAudiobook[]>("/browse/series", {
      query: { seriesName, authorId },
    }),

  getAuthorFollowStatus: (authorId: number) =>
    api.get<AuthorFollowStatus>(`/browse/authors/${authorId}/follow`),

  followAuthor: (authorId: number) =>
    api.post<void>(`/browse/authors/${authorId}/follow`, undefined),

  unfollowAuthor: (authorId: number) => api.delete<void>(`/browse/authors/${authorId}/follow`),

  getAuthorHardcoverMatch: (authorId: number) =>
    api.get<AuthorMatchStatus>(`/browse/authors/${authorId}/hardcover-match`),

  getAuthorHardcoverMatchCandidates: (authorId: number, query?: string) =>
    api.get<AuthorMatchCandidate[]>(`/browse/authors/${authorId}/hardcover-match-candidates`, {
      query: { query: query || undefined },
    }),

  // Persist-first: the backend stores the match, then refreshes the roster. When the refresh
  // fails (daily budget exhausted, source cannot resolve the id, no author-capable scraper), the
  // response is still a 200 carrying AuthorRefreshResultDto.success=false - the match itself
  // persisted, so callers must treat the request as accepted and only report the refresh as
  // pending.
  matchAuthorToHardcover: (
    authorId: number,
    sourceId: string,
    sourceName: string,
    sourceUrl?: string,
  ) =>
    api.post<AuthorRefreshResult>(`/browse/authors/${authorId}/hardcover-match`, {
      sourceId,
      sourceName,
      sourceUrl,
    }),

  unmatchAuthorFromHardcover: (authorId: number) =>
    api.delete<void>(`/browse/authors/${authorId}/hardcover-match`),

  // Synchronous (no SignalR progress, unlike seriesApi.refreshSeries): an author refresh writes
  // the unified expected-book roster directly (upsert + prune), with no pending-changes review step.
  refreshAuthor: (authorId: number) =>
    api.post<AuthorRefreshResult>(`/browse/authors/${authorId}/refresh`, undefined),

  // Fire-and-forget sweep of every matched author's unified expected-book roster (mirrors
  // seriesApi.startRefreshAll): can run for minutes at the source's rate limit, so it returns as
  // soon as it is accepted. There is no UI trigger for this yet - when one is added, follow it
  // via operationsApi.getStatus(OperationKeys.authorRosterRefreshAll).
  refreshAllAuthors: () => api.post<void>("/browse/authors/refresh-all", undefined),

  // Paged server-side: one page of authors whose matched source spells their name differently
  // from the library (after the library's initials convention is applied to both), newest first.
  // Rows come from roster refreshes; accepting one is a rename (similarValuesApi.rename).
  getAuthorPendingRefreshPage: (page: number, pageSize: number) =>
    api.get<AuthorRefreshPendingPage>("/browse/authors/pending-refresh", {
      query: { page, pageSize },
    }),

  getAuthorPendingRefreshCount: () => api.get<number>("/browse/authors/pending-refresh/count"),

  // The backend answers 204 (not 404) when the author has no pending name, which the API layer
  // reads as undefined - the normal "nothing to review" state the author page polls on every
  // visit.
  getAuthorPendingRefresh: (authorId: number) =>
    api.get<AuthorRefreshPending | undefined>(`/browse/authors/${authorId}/pending-refresh`),

  dismissAuthorPendingRefresh: (authorId: number) =>
    api.post<void>(`/browse/authors/${authorId}/pending-refresh/dismiss`, undefined),

  // Paged server-side: one page of authors whose most recent roster refresh (single or bulk)
  // failed, newest first. Retrying is just calling refreshAuthor again for the same author.
  getAuthorConsistencyIssuesPage: (page: number, pageSize: number) =>
    api.get<AuthorConsistencyIssuePage>("/browse/authors/consistency-issues", {
      query: { page, pageSize },
    }),

  // Dismisses/restores a roster entry on the same shared expected-book rows the series view
  // reads from (global ignore). The stable expected-book row id (book.id) is the preferred
  // addressing; title is the compatibility fallback for callers that only carry the natural key.
  ignoreAuthorExpectedBook: (authorId: number, ref: { id?: number; title?: string }) =>
    api.post<void>(`/browse/authors/${authorId}/expected-books/ignore`, {
      id: ref.id,
      title: ref.title || undefined,
    }),

  unignoreAuthorExpectedBook: (authorId: number, ref: { id?: number; title?: string }) =>
    api.post<void>(`/browse/authors/${authorId}/expected-books/unignore`, {
      id: ref.id,
      title: ref.title || undefined,
    }),
};

// Library Scanning & Discovered
export const libraryApi = {
  startScan: () => api.post<void>("/library/scan"),

  getDiscovered: (limit = 20, offset = 0, search?: string) =>
    api.get<DiscoveredAudiobookPage>("/library/discovered", {
      query: { limit, offset, search: search || undefined },
    }),

  deleteDiscovered: (path: string) =>
    api.delete<void>("/library/discovered", {
      query: { path },
    }),

  bulkImport: (paths: string[]) => api.post<void>("/library/discovered/bulk-import", { paths }),

  bulkImportWellTagged: () =>
    api.post<void>("/library/discovered/bulk-import-well-tagged", undefined),
};

// Consistency
export const consistencyApi = {
  // Paged server-side. The unpaged version of this returned every issue with every field
  // inline, and ExpectedValue/ActualValue hold whole metadata.opf documents and whole
  // description bodies - megabytes of JSON to render fifty rows.
  getIssues: (params: { issueType?: string; page?: number; pageSize?: number } = {}) =>
    api.get<ConsistencyIssuePage>("/consistency/issues", {
      query: {
        issueType: params.issueType,
        page: params.page,
        pageSize: params.pageSize,
      },
    }),

  getIssueCountsByType: () => api.get<Record<string, number>>("/consistency/issues/counts-by-type"),

  /** Issue count per audiobook id, for the badges in the library list. */
  getIssueSummary: () => api.get<Record<number, number>>("/consistency/issues/summary"),

  getIssuesByAudiobook: (audiobookId: number) =>
    api.get<BookConsistencyIssue[]>(`/consistency/issues/by-audiobook/${audiobookId}`),

  recheckAudiobook: (audiobookId: number) =>
    api.post<BookConsistencyIssue[]>(`/consistency/issues/recheck/${audiobookId}`),

  resolveIssue: (id: number) =>
    api.post<BookConsistencyResolveResult>(`/consistency/issues/${id}/resolve`),

  getTagMismatch: (id: number) =>
    api.get<TagMismatchField[]>(`/consistency/issues/${id}/tag-mismatch`),

  resolveTagMismatch: (id: number, fieldValues: Record<string, string | null>) =>
    api.post<BookConsistencyResolveResult>(`/consistency/issues/${id}/tag-mismatch/resolve`, {
      fieldValues,
    }),

  // Fire-and-forget: both endpoints start a background resolve and return no result body -
  // progress and the outcome arrive over SignalR (ConsistencyResolveProgress/Complete).
  resolveSelected: (issueIds: number[]) =>
    api.post<void>("/consistency/issues/resolve-selected", issueIds),

  resolveByType: (issueType: string) =>
    api.post<void>(`/consistency/issues/resolve-by-type/${encodeURIComponent(issueType)}`),

  getOrphanDirectories: () => api.get<OrphanDirectory[]>("/consistency/orphan-directories"),

  resolveOrphanDirectory: (id: number) =>
    api.post<OrphanDirectoryResolveResult>(`/consistency/orphan-directories/${id}/resolve`),

  resolveAllOrphanDirectories: () =>
    api.post<{ resolved: number; failed: number; retained: number }>(
      "/consistency/orphan-directories/resolve-all",
    ),

  // Fire-and-forget re-check of only the explicitly selected books. Shares the full check's
  // progress/complete events, so the client has one consistency-check surface to render.
  checkSelected: (audiobookIds: number[]) =>
    api.post<void>("/consistency/check-selected", { audiobookIds }),
};

// Similar Values
export const similarValuesApi = {
  // Paged server-side: groups no longer embed per-candidate book lists (book counts only), and
  // only the requested page crosses the wire.
  getSimilarAuthors: (page = 0, pageSize: number = PAGE_SIZE) =>
    api.get<SimilarValueGroupsPage>("/similar-values/similar-authors", {
      query: { page, pageSize },
    }),

  getSimilarSeries: (page = 0, pageSize: number = PAGE_SIZE) =>
    api.get<SimilarValueGroupsPage>("/similar-values/similar-series", {
      query: { page, pageSize },
    }),

  /**
   * Bounded server-backed classification of a single typed author/narrator/series entry into
   * exact-existing / similar / new, for the entry fields' indicators. Narrator is supported
   * where the narrator entry field uses it. The bounded-list invariant is what this replaces:
   * the indicators must not pull the whole name list to classify locally.
   */
  getEntryStatus: (valueType: "author" | "narrator" | "series", value: string, limit = 3) =>
    api.get<EntryStatus>("/similar-values/entry-status", {
      query: { valueType, value, limit },
    }),

  /**
   * Bounded server-side author/narrator/series type-ahead: existing names matching the typed
   * query, accent-insensitively, capped at limit. This feeds the suggestion dropdowns of the
   * author, narrator and series entry fields - the bounded replacement for the ungated flat
   * name lists, whose size grew with the library.
   */
  getAutocomplete: (valueType: "author" | "narrator" | "series", query: string, limit: number) =>
    api.get<string[]>("/similar-values/autocomplete", {
      query: { valueType, query, limit },
    }),

  // Fire-and-forget manual rename of one author or series across every book (the standard
  // update pipeline, so tags, folders and sidecars follow). Shares the alignment's operation key
  // and SignalR events (SimilarValueAlignProgress/Complete): a rename is an alignment of a
  // single value onto a new name. The backend refuses an invalid name with a 400 before
  // starting anything.
  rename: (valueType: "author" | "series", oldValue: string, newValue: string) =>
    api.post<void>("/similar-values/rename", { valueType, oldValue, newValue }),

  align: (valueType: "author" | "series", sourceValues: string[], targetValue: string) =>
    api.post<void>("/similar-values/align", {
      valueType,
      sourceValues,
      targetValue,
    }),

  // Naturally small (one row per manually-marked "not similar" pair), so this is left unpaged
  // like the rest of this resource's small per-kind lists.
  getIgnoredPairs: (valueType: "author" | "series") =>
    api.get<IgnoredSimilarValuePair[]>("/similar-values/ignored", {
      query: { valueType },
    }),

  ignorePair: (valueType: "author" | "series", value: string, againstValues: string[]) =>
    api.post<void>("/similar-values/ignore", {
      valueType,
      value,
      againstValues,
    }),

  removeIgnoredPair: (valueType: "author" | "series", id: number) =>
    api.delete<void>(`/similar-values/ignore/${id}`, {
      query: { valueType },
    }),
};

// Missing Tags
export const missingTagsApi = {
  getFields: () => api.get<MissingTagField[]>("/missing-tags/fields"),

  // Paged server-side (bounded-list invariant): a book missing even one selected critical tag
  // lands in this list, so the unpaged version returned thousands of rows to render into the DOM.
  // filters is the same BookSummaryFilter shape getAudiobooks/searchAudiobooks accept.
  getAudiobooksMissingTags: (
    fields: string[],
    params: {
      page?: number;
      pageSize?: number;
      search?: string;
      filters?: BookListFilters;
    } = {},
  ) =>
    api.get<AudiobookMissingTagsPage>("/missing-tags/audiobooks", {
      query: {
        fields,
        page: params.page,
        pageSize: params.pageSize,
        search: params.search,
        ...params.filters,
      },
    }),

  startLanguageBackfill: () => api.post<void>("/missing-tags/backfill-language"),
};

// Metadata Refresh
export const metadataRefreshApi = {
  // Single book: synchronous (bounded by the scraper's own HTTP timeouts). All ordinary
  // per-book failures are returned in the body (Success=false + Error), not thrown.
  refreshAudiobook: (id: number) =>
    api.post<MetadataRefreshResult>(`/metadata-refresh/${id}`, undefined),

  // Fire-and-forget: starts the background bulk refresh. Progress/completion arrive over
  // SignalR (MetadataRefreshProgress/Complete) and the GET /operations/metadata-refresh/status
  // endpoint, which the page recovers from via useOperationResync.
  startBulkRefresh: (olderThanUtc?: string) =>
    api.post<void>("/metadata-refresh/bulk", {
      olderThanUtc: olderThanUtc || undefined,
    }),

  // Paged server-side (bounded-list invariant). The unpaged response would return every book
  // with a pending snapshot in one payload — the same unbounded shape UrlCleanupController
  // replaced before this list. An optional field-name filter (subset match, server-side) and an
  // optional source-name filter (exact match against SourceName) narrow both the page and its
  // total; the two combine with AND.
  getPendingPage: (
    page: number,
    pageSize: number,
    fields?: readonly string[],
    sources?: readonly string[],
  ) =>
    api.get<PendingMetadataRefreshPage>("/metadata-refresh/pending", {
      query: {
        page,
        pageSize,
        fields: fields && fields.length > 0 ? fields : undefined,
        sources: sources && sources.length > 0 ? sources : undefined,
      },
    }),

  // Every id with a pending snapshot when both filters are omitted (library-list badges), or
  // every id matching the same field/source filters getPendingPage applies - the full match set,
  // not one page, for "apply/dismiss every book matching this filter".
  getPendingSummary: (fields?: readonly string[], sources?: readonly string[]) =>
    api.get<number[]>("/metadata-refresh/pending-summary", {
      query: {
        fields: fields && fields.length > 0 ? fields : undefined,
        sources: sources && sources.length > 0 ? sources : undefined,
      },
    }),

  // Single book's pending snapshot; the backend 404s when the book has none, so this resolves to
  // undefined there (the snapshot's absence is the normal state, not an error). Other failures
  // still throw.
  getPendingForAudiobook: (id: number) =>
    getOrUndefined<PendingMetadataRefresh>(`/metadata-refresh/${id}/pending`),

  dismissPending: (id: number) => api.post<void>(`/metadata-refresh/${id}/dismiss`, undefined),

  // Synchronous: deletes the pending snapshot for every explicitly selected book without applying
  // it (a pure DB delete, unlike apply-selected/refresh-selected - no SignalR progress needed).
  dismissSelected: (audiobookIds: number[]) =>
    api.post<DismissSelectedMetadataRefreshResult>("/metadata-refresh/dismiss-selected", {
      audiobookIds,
    }),

  // Fire-and-forget refresh of only the explicitly selected books. Reuses the bulk-refresh
  // operation key, so a selected refresh and the all-books sweep stay mutually exclusive.
  refreshSelected: (audiobookIds: number[]) =>
    api.post<void>("/metadata-refresh/bulk-selected", { audiobookIds }),

  // Fire-and-forget single-book apply, for the pending list's per-row quick apply: resolves (202)
  // once the server has accepted it, and the outcome arrives as a SingleBookOperationComplete
  // SignalR event (see useSingleBookOperation). A 409 means this book is already being applied or
  // another operation is rewriting its file. Omitted/empty
  // fields applies every field the snapshot recorded as changed. `splitTitleOnColon` (default
  // off) opts into recovering a "Title: Subtitle" pair from a raw scraped title at its first
  // colon-space - see helpers/titleSplitter.ts.
  // `primarySeriesName` picks which of the snapshot's series becomes the book's primary one when
  // the Series field is applied; left out, the server keeps the book's current primary if the
  // source still lists it (the same choice a bulk apply makes).
  // `mainAuthorName` is the explicit main-author pick when the Authors field is applied: a name, or
  // "" for "no main author"; left out, the library's choice rules decide (default: keep the current).
  // `replaceExisting` is the user's answer to the duplicate-target dialog: without it, an apply
  // whose new library path is already occupied is reported as a `targetExists` outcome.
  applyPending: (
    id: number,
    fields?: readonly string[],
    splitTitleOnColon: boolean = false,
    primarySeriesName?: string,
    replaceExisting: boolean = false,
    mainAuthorName?: string,
  ) =>
    api.post<void>(`/metadata-refresh/${id}/apply`, {
      fields: fields && fields.length > 0 ? fields : undefined,
      splitTitleOnColon,
      primarySeriesName,
      replaceExisting,
      mainAuthorName,
    }),

  // Read-only preview of where the same apply would file the book, and whether another file
  // already sits there - so the page can show the duplicate-target dialog before applying. Takes
  // the same arguments as applyPending (minus replaceExisting). Resolves to undefined when there
  // is nothing to check (204: no pending snapshot, no applicable field).
  checkApplyTarget: (
    id: number,
    fields?: readonly string[],
    splitTitleOnColon: boolean = false,
    primarySeriesName?: string,
    mainAuthorName?: string,
  ) =>
    api.post<TargetPathCheckResult | undefined>(`/metadata-refresh/${id}/apply/check-target`, {
      fields: fields && fields.length > 0 ? fields : undefined,
      splitTitleOnColon,
      primarySeriesName,
      mainAuthorName,
    }),

  // Fire-and-forget: applies the full pending snapshot to every explicitly selected book.
  // Progress/completion arrive over SignalR (MetadataApplyProgress/Complete). `splitTitleOnColon`
  // (default off) - see applyPending above.
  applySelected: (audiobookIds: number[], splitTitleOnColon: boolean = false) =>
    api.post<void>("/metadata-refresh/apply-selected", { audiobookIds, splitTitleOnColon }),

  // Fire-and-forget: applies the full pending snapshot to every book whose stored changed-fields
  // are entirely contained in `fields` and (when given) whose source is one of `sources` - the
  // same two filters the pending list applies, unbounded by page or selection size. At least one
  // of the two must be non-empty. `splitTitleOnColon` (default off) - see applyPending above.
  applyFiltered: (
    fields: readonly string[],
    splitTitleOnColon: boolean = false,
    sources: readonly string[] = [],
  ) => api.post<void>("/metadata-refresh/apply-filtered", { fields, splitTitleOnColon, sources }),

  // Synchronous: re-diffs every pending snapshot against the library, series mapping patterns,
  // and changed-fields logic as they stand right now, without re-fetching anything from a
  // source. No SignalR progress - it never touches a scraper, so it runs and returns in one call.
  reevaluatePending: () =>
    api.post<MetadataRefreshReevaluateResult>("/metadata-refresh/reevaluate", undefined),
};

// Bulk online-metadata search: fan out a search across the selected sources for many books at
// once, and process the results as two paged lists (Pending / Failed-Rejected).
export const pendingOnlineMatchApi = {
  // Fire-and-forget: starts the background bulk search. Progress/completion arrive over SignalR
  // (PendingOnlineMatchSearchProgress/Complete) and GET /operations/pending-online-match-search/
  // status, which the page recovers from via useOperationResync.
  startSearchSelected: (audiobookIds: number[], sourceNames: string[]) =>
    api.post<void>("/pending-online-match/search-selected", { audiobookIds, sourceNames }),

  // Paged server-side (bounded-list invariant), one list per status.
  getPendingPage: (page: number, pageSize: number) =>
    api.get<PendingOnlineMatchPage>("/pending-online-match/pending", { query: { page, pageSize } }),

  getFailedPage: (page: number, pageSize: number) =>
    api.get<PendingOnlineMatchPage>("/pending-online-match/failed", { query: { page, pageSize } }),

  // Fire-and-forget single-book action: resolves (202) once the server has accepted the pick, then
  // fetches full details for the chosen candidate and hands them to the normal pending
  // metadata-refresh review/apply flow, resolving the book's row here. The outcome arrives as a
  // SingleBookOperationComplete SignalR event (see useSingleBookOperation); a 409 means this book
  // is already being selected or another operation is rewriting its file.
  selectResult: (id: number, resultIndex: number) =>
    api.post<void>(`/pending-online-match/${id}/select`, { resultIndex }),

  reject: (id: number) => api.post<void>(`/pending-online-match/${id}/reject`, undefined),

  dismiss: (id: number) => api.delete<void>(`/pending-online-match/${id}`),
};

// Url cleanup
export const urlCleanupApi = {
  getDirtyUrlPage: (page: number, pageSize: number) =>
    api.get<UrlCleanupPage>("/url-cleanup/audiobooks", { query: { page, pageSize } }),

  apply: (audiobookIds: number[]) =>
    api.post<ApplyUrlCleanupResult>("/url-cleanup/apply", { audiobookIds }),

  // Fire-and-forget clean of every currently-dirty book, not just the visible page. Progress and
  // completion arrive over SignalR (UrlCleanupProgress/UrlCleanupComplete); the operation status
  // is recoverable via operationsApi.getStatus(OperationKeys.urlCleanupApply).
  applyAll: () => api.post<void>("/url-cleanup/apply-all", undefined),
};

// Operations
export const operationsApi = {
  getStatus: (key: string) => api.get<OperationStatus>(`/operations/${key}/status`),
};

// Series
export const seriesApi = {
  // Paged server-side (bounded-list invariant): the union of every distinct series value in the
  // library used to be computed and returned whole. search and matched are the server-side
  // filters; the page's totals aren't the header badge counts (see getSeriesCounts).
  getSeriesPage: (
    page: number,
    pageSize: number,
    search?: string,
    filters: SeriesListFilters = {},
    sort: ListSort = {},
  ) =>
    api.get<SeriesOverviewPage>("/series", {
      query: { page, pageSize, search: search || undefined, ...filters, ...sort },
    }),

  /** Total/matched/unmatched series for the overview header badges, independent of any page. */
  getSeriesCounts: () => api.get<SeriesCounts>("/series/counts"),

  // ownedSearch/ownedFilters (Bug 8 unification): the same text search and BookSummaryFilter
  // fields getAudiobooks/searchAudiobooks accept, scoped to the owned-books section only.
  getSeriesDetail: (
    seriesName: string,
    params: {
      ownedPage?: number;
      ownedPageSize?: number;
      missingPage?: number;
      missingPageSize?: number;
      ignoredMissingPage?: number;
      ignoredMissingPageSize?: number;
      ignoredUpcomingPage?: number;
      ignoredUpcomingPageSize?: number;
      partMismatchPage?: number;
      partMismatchPageSize?: number;
      upcomingPage?: number;
      upcomingPageSize?: number;
      ownedSearch?: string;
      ownedFilters?: BookListFilters;
    } = {},
  ) => {
    const { ownedSearch, ownedFilters, ...pagingParams } = params;
    return api.get<SeriesDetail>("/series/detail", {
      query: {
        seriesName,
        ...pagingParams,
        q: ownedSearch || undefined,
        ...ownedFilters,
      },
    });
  },

  getMatchCandidates: (seriesName: string) =>
    api.get<SeriesMatchCandidate[]>("/series/match-candidates", {
      query: { seriesName },
    }),

  searchMatchCandidates: (seriesName: string, query: string) =>
    api.get<SeriesMatchCandidate[]>("/series/match-candidates/search", {
      query: { seriesName, query },
    }),

  matchSeries: (
    seriesName: string,
    sourceName: string,
    sourceId: string,
    confidence?: number,
    includeOmnibusEditions?: boolean,
  ) =>
    api.post<SeriesOverview>(
      "/series/match",
      {
        sourceName,
        sourceId,
        confidence,
        includeOmnibusEditions,
      },
      {
        query: { seriesName },
      },
    ),

  setIncludeOmnibusEditions: (seriesName: string, includeOmnibusEditions: boolean) =>
    api.post<SeriesOverview>(
      "/series/include-omnibus-editions",
      { includeOmnibusEditions },
      {
        query: { seriesName },
      },
    ),

  startBulkMatch: (confidenceThreshold: number, seriesNames?: string[]) =>
    api.post<void>("/series/match/bulk", {
      confidenceThreshold,
      seriesNames,
    }),

  // Synchronous single-series refresh from its matched source: returns whether the source
  // differed from the library (and by how many explicit changes). A refresh that found changes
  // stores a pending snapshot for the series; a no-change refresh reports HasChanges=false.
  refreshSeries: (seriesName: string) =>
    api.post<SeriesRefreshResult>("/series/refresh", undefined, {
      query: { seriesName },
    }),

  // Fire-and-forget bulk refresh of every matched series. Progress/completion arrive over
  // SignalR (SeriesRefreshProgress/Complete); only series whose refresh found changes appear
  // in the pending list afterwards.
  startRefreshAll: () => api.post<void>("/series/refresh-all"),

  // Paged server-side (bounded-list invariant): one page of the series with a pending refresh
  // snapshot, all of whose rows exist only because a refresh found explicit changes.
  getSeriesPendingPage: (page: number, pageSize: number) =>
    api.get<SeriesRefreshPendingPage>("/series/pending", {
      query: { page, pageSize },
    }),

  getSeriesPendingCount: () => api.get<number>("/series/pending/count"),

  // Paged server-side: one page of series whose most recent refresh (single or bulk) failed,
  // newest first. Retrying is just calling refreshSeries again for the same series name.
  getConsistencyIssuesPage: (page: number, pageSize: number) =>
    api.get<SeriesConsistencyIssuePage>("/series/consistency-issues", {
      query: { page, pageSize },
    }),

  // The stored pending snapshot for one series; the backend 404s when none exists (a refresh that
  // found no changes leaves nothing pending), so this resolves to undefined there - the absence
  // is the normal state, not an error. Other failures still throw.
  getSeriesPending: (seriesName: string) =>
    getOrUndefined<SeriesRefreshPending>("/series/pending/detail", {
      query: { seriesName },
    }),

  dismissSeriesPending: (seriesName: string) =>
    api.post<void>("/series/pending/dismiss", undefined, {
      query: { seriesName },
    }),

  // Fire-and-forget: applies the accepted changes of a pending series refresh (and optionally
  // adopts the source's series name). Progress/completion arrive over SignalR
  // (SeriesRefreshApplyProgress/Complete) and via the GET
  // /operations/series-refresh-apply/status endpoint.
  applySeriesPending: (seriesName: string, request: SeriesRefreshApplyRequest) =>
    api.post<void>("/series/pending/apply", request, {
      query: { seriesName },
    }),

  ignoreExpectedBook: (seriesName: string, position?: string | null, title?: string | null) =>
    api.post<void>(
      "/series/expected-books/ignore",
      { position: position || undefined, title: title || undefined },
      {
        query: { seriesName },
      },
    ),

  unignoreExpectedBook: (seriesName: string, position?: string | null, title?: string | null) =>
    api.post<void>(
      "/series/expected-books/unignore",
      { position: position || undefined, title: title || undefined },
      {
        query: { seriesName },
      },
    ),

  getMissingBookCandidates: (seriesName: string, position?: string | null, title?: string | null) =>
    api.get<SeriesBookCandidate[]>("/series/expected-books/candidates", {
      query: { seriesName, position: position || undefined, title: title || undefined },
    }),

  applyMissingBook: (
    seriesName: string,
    audiobookId: number,
    position?: string | null,
    title?: string | null,
  ) =>
    api.post<void>(
      "/series/expected-books/apply",
      {
        audiobookId,
        position: position || undefined,
        title: title || undefined,
      },
      {
        query: { seriesName },
      },
    ),

  // Paged server-side (bounded-list invariant): one page of missing books with each row's ranked
  // candidate list (per-row candidates are capped server-side too).
  getBulkMissingBookCandidates: (seriesName: string, page: number, pageSize: number) =>
    api.get<SeriesBulkCandidatePage>("/series/expected-books/bulk-candidates", {
      query: { seriesName, page, pageSize },
    }),

  // Fire-and-forget: accepts only the rows the user assigned (position/title address the roster
  // entry, audiobookId the chosen library book), reports progress over SignalR.
  startBulkMissingBookApply: (seriesName: string, selections: ApplyMissingBookSelection[]) =>
    api.post<void>("/series/expected-books/apply-bulk", { selections }, { query: { seriesName } }),

  // Series mapping patterns are owned by a Series now (the target is always the owning series'
  // name, so the wire shape has no mappedSeries field and every call is scoped by seriesName in
  // the query string). These replaced the global settings-serial mapping CRUD. The list is
  // already capped server-side at the repository's per-series limit (bounded-list invariant).
  getSeriesMappings: (seriesName: string) =>
    api.get<SeriesMapping[]>("/series/mappings", {
      query: { seriesName },
    }),

  createSeriesMapping: (seriesName: string, mapping: SeriesMappingBase) =>
    api.post<SeriesMapping>("/series/mappings", mapping, {
      query: { seriesName },
    }),

  updateSeriesMapping: (seriesName: string, mappingId: number, mapping: SeriesMapping) =>
    api.put<SeriesMapping>(`/series/mappings/${mappingId}`, mapping, {
      query: { seriesName },
    }),

  deleteSeriesMapping: (seriesName: string, mappingId: number) =>
    api.delete<void>(`/series/mappings/${mappingId}`, {
      query: { seriesName },
    }),

  // Fire-and-forget: clears Series/SeriesPart on every owned book and removes the catalog row
  // (roster, mapping patterns) and any pending refresh snapshot. Progress/completion arrive over
  // SignalR (SeriesDeleteProgress/Complete) and via GET /operations/series-delete/status.
  startDeleteSeries: (seriesName: string) => api.delete<void>("/series", { query: { seriesName } }),

  getFollowStatus: (seriesName: string) =>
    api.get<SeriesFollowStatus>("/series/follow", { query: { seriesName } }),

  followSeries: (seriesName: string) =>
    api.post<void>("/series/follow", undefined, { query: { seriesName } }),

  unfollowSeries: (seriesName: string) =>
    api.delete<void>("/series/follow", { query: { seriesName } }),
};

// Upcoming Releases
export const upcomingReleasesApi = {
  // The consolidated view (no filter) and the author/series-detail-scoped views share this one
  // endpoint - authorId/seriesId narrow it server-side.
  getUpcomingReleases: (
    params: { authorId?: number; seriesId?: number; limit?: number; offset?: number } = {},
  ) =>
    api.get<PaginatedResult<UpcomingRelease>>("/upcoming-releases", {
      query: {
        authorId: params.authorId,
        seriesId: params.seriesId,
        limit: params.limit,
        offset: params.offset,
      },
    }),

  removeUpcomingRelease: (id: number) => api.delete<void>(`/upcoming-releases/${id}`),

  // Dismisses a "Roster"-sourced item (no backing UpcomingRelease row to DELETE): sets IsIgnored
  // on the matching series/author roster entry, addressed by SeriesName(+SeriesPosition)+Title or
  // AuthorId+Title - exactly one of seriesName/authorId must be set, matching the item's Source.
  dismissRosterUpcomingRelease: (dto: DismissRosterUpcomingRelease) =>
    api.post<void>("/upcoming-releases/dismiss-roster", dto),

  // Polls every followed-and-matched author/series right now rather than waiting for the
  // periodic worker's next tick.
  refreshUpcomingReleases: () => api.post<void>("/upcoming-releases/refresh", undefined),
};

// Metadata Search
export const metadataSearchApi = {
  getServices: () => api.get<MetadataSearchServiceInfo[]>("/metadata-search/services"),

  searchSource: (source: string, q: string) =>
    api.get<MetadataSearchResult[]>(`/metadata-search/${source}`, {
      query: { q },
    }),

  // `queriesBySource` replaces `q` for the sources it names: sent only while the search box still
  // holds the default query, which is written per source (see getDefaultQuery).
  searchMultiple: (sources: string[], q: string, queriesBySource?: Record<string, string>) =>
    api.post<MetadataMultiSourceSearchResult>("/metadata-search/multi", {
      sources,
      q,
      queriesBySource,
    }),

  getBookDetails: (path: string) =>
    api.post<MetadataSearchResult>("/metadata-search/details", { path }),

  // The query the search dialog is seeded with, built server-side so the library's
  // search-initials handling is applied by the one implementation the bulk search also uses.
  // `query` is written with the library-wide initials handling; `queriesBySource` holds the one for
  // every source, each written with the handling that applies to that source.
  getDefaultQuery: (book: {
    authors: readonly string[] | undefined;
    bookName: string | undefined;
    fileName: string | undefined;
    mainAuthor?: string | undefined;
  }) =>
    api.post<{ query: string; queriesBySource?: Record<string, string> | null }>(
      "/metadata-search/default-query",
      {
        authors: book.authors,
        bookName: book.bookName,
        fileName: book.fileName,
        mainAuthor: book.mainAuthor,
      },
    ),

  getProxyImageUrl: (url: string) =>
    `/api/metadata-search/proxy-image?url=${encodeURIComponent(url)}`,
};

// Settings
export const settingsApi = {
  getSystemInfo: () => api.get<SystemInfo>("/settings/system_info"),

  getLanguages: () => api.get<LanguageOptions>("/settings/languages"),

  getBookQualifiers: () => api.get<BookQualifierOptions>("/settings/book-qualifiers"),

  getQualifierIndicators: () => api.get<QualifierIndicators>("/settings/qualifier-indicators"),

  // Replaces the whole rule set (it is small, and always read and written as one unit).
  updateQualifierIndicators: (indicators: QualifierIndicators["indicators"]) =>
    api.put<QualifierIndicators>("/settings/qualifier-indicators", { indicators }),

  getMetadataApplyRules: () => api.get<MetadataApplyRules>("/settings/metadata-apply-rules"),

  // A field left out keeps its stored rules.
  updateMetadataApplyRules: (body: UpdateMetadataApplyRules) =>
    api.put<MetadataApplyRules>("/settings/metadata-apply-rules", body),

  getMetadataChoiceRules: () => api.get<MetadataChoiceRules>("/settings/metadata-choice-rules"),

  // A choice left out keeps its stored rules.
  updateMetadataChoiceRules: (body: UpdateMetadataChoiceRules) =>
    api.put<MetadataChoiceRules>("/settings/metadata-choice-rules", body),

  // Saves the preferred order of the online metadata sources. The order (with every registered
  // source) is read back through metadataSearchApi.getServices().
  updateMetadataSourceOrder: (sources: string[]) =>
    api.put<MetadataSourceOrder>("/settings/metadata-source-order", { sources }),

  getLibrarySettings: () => api.get<LibrarySettings>("/settings/library"),

  updateLibrarySettings: (settings: UpdateLibrarySettings) =>
    api.put<LibrarySettings>("/settings/library", settings),

  getScheduledTasks: () => api.get<ScheduledTask[]>("/settings/tasks"),
};

// Saved filter presets of the library lists (books, series, authors). A preset is the list's
// filters as its endpoint takes them; the search text is not part of one.
export const filterPresetsApi = {
  list: (scope: FilterPresetScope) =>
    api.get<FilterPreset[]>("/filter-presets", { query: { scope } }),

  create: (scope: FilterPresetScope, name: string, filters: Record<string, unknown>) =>
    api.post<FilterPreset>("/filter-presets", { scope, name, filters }),

  // Renaming and overwriting with the current filters are the same call: it replaces both.
  update: (id: number, name: string, filters: Record<string, unknown>) =>
    api.put<FilterPreset>(`/filter-presets/${id}`, { name, filters }),

  remove: (id: number) => api.delete<void>(`/filter-presets/${id}`),
};

// Files
export const filesApi = {
  getDirectoryContents: (path: string) =>
    api.post<BookFileInfo[]>("/files/directory_contents", { path }),

  deleteDirectory: (path: string) => api.post<void>("/files/delete_directory", { path }),

  deleteBook: (bookPath: string) => api.post<void>("/files/delete_directory", { path: bookPath }),

  getCoverUrl: (path: string) =>
    withCoverVersion(`/api/files/cover?path=${encodeURIComponent(path)}`),
};
