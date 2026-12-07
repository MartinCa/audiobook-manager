import { BookQualifierBadges } from "@/components/BookQualifierBadges";
import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, ChevronRight, Loader2, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { LinkButton } from "../link-button";
import { PendingOnlineMatchRowPanel } from "./PendingOnlineMatchRowPanel";
import { SectionPager } from "./SectionPager";
import { pendingOnlineMatchApi } from "@/services/api";
import { queryKeys } from "@/lib/queryKeys";
import { SingleBookOperations } from "@/constants/signalrEvents";
import {
  useSingleBookOperation,
  type SingleBookOperationCompletePayload,
} from "@/hooks/useSingleBookOperation";
import { mergeKeptRows, useKeptRowState } from "@/hooks/useKeptRows";
import { holdsPlaceWhenGone, type OperationOutcomeState } from "@/helpers/operationOutcome";
import { OperationOutcomeBadge, OperationOutcomeMessage } from "./OperationOutcome";
import type { PageSizeOption } from "@/constants/paging";
import { usePageSize } from "@/hooks/usePageSize";
import { formatDateTime } from "@/helpers/formatHelpers";
import { handleApiError } from "@/lib/api";
import { notifications } from "@/lib/notifications";
import type { PendingOnlineMatchListItem } from "@/types/PendingOnlineMatch";

const itemKey = (item: PendingOnlineMatchListItem) => item.audiobookId;

/** What a finished selection is called on its row; a failure is always "Failed". */
const SELECT_OUTCOME_LABELS = { completed: "Match selected" };

/**
 * The two-list page a bulk "Search Online Metadata" run is processed from: Pending (a book still
 * awaiting a selection or a reject) and Failed/Rejected (a book the user rejected every candidate
 * for). Both lists reuse the same book-row shell; only their per-row actions differ.
 */
export function PendingOnlineMatches() {
  const queryClient = useQueryClient();
  const [pendingPage, setPendingPage] = useState(0);
  const [failedPage, setFailedPage] = useState(0);
  const [pageSize, setPageSize] = usePageSize();
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [rejectingId, setRejectingId] = useState<number | null>(null);
  const [dismissingId, setDismissingId] = useState<number | null>(null);

  // A selected row leaves the server's list once it is settled. It stays where it was, marked with
  // how it ended, until the page, page size or the page itself is left, so the rows below it do
  // not jump just as the user reaches for the next one. Keyed by the page the user *asked for*:
  // the page actually fetched is clamped to the server's page count, which shrinks when the last
  // row of the last page finishes, and that must not read as the user leaving the view.
  const kept = useKeptRowState<PendingOnlineMatchListItem, OperationOutcomeState>(
    `${pendingPage}:${pageSize}`,
    holdsPlaceWhenGone,
  );

  // The page actually fetched must never exceed what's known to exist, or a shrinking list
  // (e.g. rejecting the last item on the final page) leaves the query asking for a page that no
  // longer exists - it comes back with items: [] while total still reads > 0, and with the
  // pager's own clamped page count landing at 1 the pager hides too: permanently empty, no way to
  // page back. The fix (mirroring LibraryConsistency.tsx's overview/page split) is to source
  // `total` from a query that is *not* the one whose page can go stale: a dedicated page-0 fetch,
  // decoupled from wherever the user is paged to. `total` is the same number regardless of which
  // page answered it, so this is always current (it refetches like any other query on
  // invalidateViews) and never trusts a placeholder-carried total left over from a different
  // page's cached response - the bug an earlier version of this fix hit, which computed the page
  // count from the *displayed* page's own query and oscillated between two page counts (one from
  // fresh data, one from a stale cached placeholder for a different key) instead of converging.
  // When currentPendingPage is itself 0 this count query and the items query below share one
  // queryKey, so TanStack Query dedups them into a single request rather than fetching twice.
  const { data: pendingCountData, isFetching: pendingCountFetching } = useQuery({
    queryKey: queryKeys.pendingOnlineMatch.pendingPage(0, pageSize),
    queryFn: () => pendingOnlineMatchApi.getPendingPage(0, pageSize),
  });
  const { data: failedCountData } = useQuery({
    queryKey: queryKeys.pendingOnlineMatch.failedPage(0, pageSize),
    queryFn: () => pendingOnlineMatchApi.getFailedPage(0, pageSize),
  });

  const pendingTotal = pendingCountData?.total ?? 0;
  const pendingPageCount = Math.max(1, Math.ceil(pendingTotal / pageSize));
  // While a finished row is being held, stay on the page it is on even if the server has since
  // dropped that page (it was the last row of the last page): clamping back would swap the whole
  // view under the cursor, which is the jump this exists to avoid.
  const currentPendingPage = kept.holding
    ? pendingPage
    : Math.min(pendingPage, pendingPageCount - 1);
  // When nothing is held the requested page must be the displayed one. Left stale (page 2 emptied
  // by a reject, display clamped to page 1, request still page 2), the next selection would start
  // holding and the query would jump back to the page that no longer exists, taking the other rows
  // with it. Waits for the count so a still-loading total (read as 0) is not mistaken for a clamp.
  // Only from a settled count: a refetching one still holds the old total.
  if (
    !kept.holding &&
    pendingCountData &&
    !pendingCountFetching &&
    pendingPage !== currentPendingPage
  ) {
    setPendingPage(currentPendingPage);
  }

  const failedTotal = failedCountData?.total ?? 0;
  const failedPageCount = Math.max(1, Math.ceil(failedTotal / pageSize));
  const currentFailedPage = Math.min(failedPage, failedPageCount - 1);

  const { data: pendingData, isLoading: pendingLoading } = useQuery({
    queryKey: queryKeys.pendingOnlineMatch.pendingPage(currentPendingPage, pageSize),
    placeholderData: keepPreviousData,
    queryFn: () => pendingOnlineMatchApi.getPendingPage(currentPendingPage, pageSize),
  });

  const { data: failedData, isLoading: failedLoading } = useQuery({
    queryKey: queryKeys.pendingOnlineMatch.failedPage(currentFailedPage, pageSize),
    placeholderData: keepPreviousData,
    queryFn: () => pendingOnlineMatchApi.getFailedPage(currentFailedPage, pageSize),
  });

  const handlePageSizeChange = (size: PageSizeOption) => {
    setPageSize(size);
    setPendingPage(0);
    setFailedPage(0);
  };

  const pendingItems = useMemo(
    () => (pendingData?.items ?? []) as PendingOnlineMatchListItem[],
    [pendingData],
  );
  const failedItems = (failedData?.items ?? []) as PendingOnlineMatchListItem[];

  const invalidateViews = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.pendingOnlineMatch.all() });
  };

  // Selecting a candidate runs in the background: the row collapses as soon as the server accepts
  // the pick, and the outcome arrives here (not in the row panel, which has unmounted by then).
  const invalidateAfterSelect = () => {
    invalidateViews();
    void queryClient.invalidateQueries({ queryKey: queryKeys.metadataRefresh.all() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.books.all() });
  };
  const pendingRows = useMemo(
    () => mergeKeptRows(pendingItems, itemKey, kept),
    [pendingItems, kept],
  );
  const { keepAt, release: releaseRow, recordOutcome } = kept;
  const keepRow = (item: PendingOnlineMatchListItem) =>
    keepAt(
      item,
      itemKey(item),
      pendingRows.findIndex((row) => row.key === itemKey(item)),
    );
  const { busyIds: selectingIds, start: startSelect } = useSingleBookOperation(
    SingleBookOperations.pendingMatchSelect,
    (event: SingleBookOperationCompletePayload) => {
      recordOutcome(event.audiobookId, { status: event.status, message: event.message });
      if (event.status === "failed") {
        notifications.error(event.message ?? "Selecting the match failed");
      } else {
        // The server settles the pick by the automated apply rules: what they accept is applied,
        // a diff-less candidate records nothing, and only a changeset with an Ask me field is left
        // on the book's pending metadata banner. The event doesn't say which, so this can't promise
        // any one outcome.
        notifications.success(
          "Match selected — changes the automated rules accept are applied; anything needing review appears on the book's pending metadata banner.",
        );
      }
      invalidateAfterSelect();
    },
    invalidateAfterSelect,
  );

  const handleReject = async (id: number) => {
    setRejectingId(id);
    try {
      await pendingOnlineMatchApi.reject(id);
      notifications.success("Moved to Failed/Rejected");
      if (expandedId === id) setExpandedId(null);
      invalidateViews();
    } catch (err: unknown) {
      notifications.error(handleApiError(err).message);
    } finally {
      setRejectingId(null);
    }
  };

  const handleDismiss = async (id: number) => {
    setDismissingId(id);
    try {
      await pendingOnlineMatchApi.dismiss(id);
      notifications.success("Dismissed");
      invalidateViews();
    } catch (err: unknown) {
      notifications.error(handleApiError(err).message);
    } finally {
      setDismissingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <LinkButton variant="ghost" render={<Link to="/library" />}>
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back to Library
        </LinkButton>
      </div>

      <div>
        <h1 className="text-foreground flex items-center gap-2 text-2xl font-bold">
          <Search className="text-primary h-6 w-6" />
          Pending Online Matches
        </h1>
        <p className="text-muted-foreground text-sm">
          Results from a bulk "Search Online Metadata" run. Expand a pending book to pick a match,
          or reject it to move it to the Failed/Rejected list below.
        </p>
      </div>

      <div className="space-y-3">
        <h2 className="text-foreground text-lg font-bold">Pending ({pendingTotal})</h2>

        {pendingLoading ? (
          <div className="text-muted-foreground flex flex-col items-center justify-center py-16">
            <Loader2 className="text-primary mb-3 h-8 w-8 animate-spin" />
            <p className="text-sm">Loading pending matches...</p>
          </div>
        ) : pendingTotal === 0 && pendingRows.length === 0 ? (
          <Card className="p-8 text-center">
            <p className="text-muted-foreground text-sm">
              No pending online matches. Start a bulk search from the library's selection toolbar.
            </p>
          </Card>
        ) : (
          <div className="space-y-2">
            {pendingRows.map(({ item, gone, outcome }) => {
              const isSelecting = selectingIds.has(item.audiobookId);
              // A settled row the server no longer lists is only a placeholder: nothing to open.
              const isInert = isSelecting || gone;
              const isExpanded = expandedId === item.audiobookId && !gone;
              return (
                <div
                  key={item.audiobookId}
                  className="border-border bg-card overflow-hidden rounded-lg border"
                >
                  <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:gap-3">
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      disabled={isInert}
                      onClick={() => setExpandedId(isExpanded ? null : item.audiobookId)}
                    >
                      {isExpanded ? (
                        <ChevronDown className="text-muted-foreground h-4 w-4 shrink-0" />
                      ) : (
                        <ChevronRight className="text-muted-foreground h-4 w-4 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-foreground font-semibold break-words">
                          {item.authors.join(", ")} &mdash; {item.bookName}
                          <BookQualifierBadges qualifiers={item.qualifiers} className="ml-2" />
                        </div>
                        <OperationOutcomeMessage outcome={outcome} />
                        {item.hasPendingRefresh && !gone && (
                          <Badge
                            variant="outline"
                            className="mt-1 h-auto max-w-full text-[10px] whitespace-normal"
                          >
                            Has pending metadata changes — selecting a match replaces them
                          </Badge>
                        )}
                        <div className="text-muted-foreground mt-0.5 text-xs">
                          {/* The timestamp is dropped on phones: it wraps the title column away. */}
                          <span className="max-sm:hidden">
                            Searched {formatDateTime(item.searchedAt)} ·{" "}
                          </span>
                          {item.results.length} {item.results.length === 1 ? "result" : "results"}
                        </div>
                        {/* Pills from sm: up; on phones the same badges read as one plain line. */}
                        <div className="mt-1.5 flex flex-wrap gap-1 max-sm:gap-0">
                          {item.sourceNames.map((source) => (
                            <Badge
                              key={source}
                              variant="outline"
                              className="text-[10px] max-sm:h-auto max-sm:border-0 max-sm:bg-transparent max-sm:p-0 max-sm:text-xs max-sm:font-normal max-sm:not-last:after:mr-1 max-sm:not-last:after:content-['·']"
                            >
                              {source}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    </button>
                    {/* Phones: the actions get their own full-width row under the title.
                        From sm: up the wrapper vanishes and they sit beside it as before. */}
                    <div className="flex flex-wrap items-center gap-2 sm:contents">
                      <div className="basis-full empty:hidden sm:basis-auto">
                        <OperationOutcomeBadge
                          busy={isSelecting}
                          busyLabel="Selecting…"
                          outcome={outcome}
                          labels={SELECT_OUTCOME_LABELS}
                        />
                      </div>
                      <LinkButton
                        className="flex-1 sm:flex-none"
                        variant="ghost"
                        render={
                          <Link
                            to="/library/book/$bookId"
                            params={{ bookId: String(item.audiobookId) }}
                          />
                        }
                      >
                        View
                      </LinkButton>
                      <Button
                        className="flex-1 sm:flex-none"
                        variant="outline"
                        disabled={rejectingId === item.audiobookId || isInert}
                        onClick={() => {
                          void handleReject(item.audiobookId);
                        }}
                      >
                        {rejectingId === item.audiobookId ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <X className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Reject
                      </Button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="border-border bg-muted/20 border-t p-3">
                      <PendingOnlineMatchRowPanel
                        item={item}
                        start={async (request) => {
                          keepRow(item);
                          try {
                            await startSelect(item.audiobookId, request);
                          } catch (err) {
                            releaseRow(item.audiobookId);
                            throw err;
                          }
                          setExpandedId(null);
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}

            <SectionPager
              currentPage={currentPendingPage}
              pageCount={Math.max(pendingPageCount, currentPendingPage + 1)}
              totalCount={
                kept.holding
                  ? Math.max(pendingTotal, currentPendingPage * pageSize + pendingRows.length)
                  : pendingTotal
              }
              pageSize={pageSize}
              onPageChange={setPendingPage}
              onPageSizeChange={handlePageSizeChange}
            />
          </div>
        )}
      </div>

      <div className="space-y-3">
        <h2 className="text-foreground text-lg font-bold">Failed / Rejected ({failedTotal})</h2>

        {failedLoading ? (
          <div className="text-muted-foreground flex flex-col items-center justify-center py-16">
            <Loader2 className="text-primary mb-3 h-8 w-8 animate-spin" />
            <p className="text-sm">Loading failed/rejected matches...</p>
          </div>
        ) : failedTotal === 0 ? (
          <Card className="p-8 text-center">
            <p className="text-muted-foreground text-sm">No failed or rejected matches.</p>
          </Card>
        ) : (
          <div className="space-y-2">
            {failedItems.map((item) => (
              <div
                key={item.audiobookId}
                className="border-border bg-card flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-foreground font-semibold break-words">
                    {item.authors.join(", ")} &mdash; {item.bookName}
                    <BookQualifierBadges qualifiers={item.qualifiers} className="ml-2" />
                  </div>
                  <div className="text-muted-foreground mt-0.5 text-xs max-sm:hidden">
                    Searched {formatDateTime(item.searchedAt)}
                  </div>
                </div>
                <div className="flex items-center gap-2 sm:contents">
                  <LinkButton
                    className="flex-1 sm:flex-none"
                    variant="ghost"
                    render={
                      <Link
                        to="/library/book/$bookId"
                        params={{ bookId: String(item.audiobookId) }}
                      />
                    }
                  >
                    View
                  </LinkButton>
                  <Button
                    className="flex-1 sm:flex-none"
                    variant="outline"
                    disabled={dismissingId === item.audiobookId}
                    onClick={() => {
                      void handleDismiss(item.audiobookId);
                    }}
                  >
                    {dismissingId === item.audiobookId ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    Dismiss
                  </Button>
                </div>
              </div>
            ))}

            <SectionPager
              currentPage={currentFailedPage}
              pageCount={failedPageCount}
              totalCount={failedTotal}
              pageSize={pageSize}
              onPageChange={setFailedPage}
              onPageSizeChange={handlePageSizeChange}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export default PendingOnlineMatches;
