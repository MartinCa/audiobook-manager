using AudiobookManager.Api.Async;
using AudiobookManager.Api.Dtos;
using AudiobookManager.Database.Models;
using AudiobookManager.Database.Repositories;
using AudiobookManager.Scraping;
using AudiobookManager.Scraping.RateLimiting;
using AudiobookManager.Scraping.Scrapers;
using AudiobookManager.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Net.Http.Headers;

namespace AudiobookManager.Api.Controllers;

[Route("api/[controller]")]
[ApiController]
public class BrowseController : ControllerBase
{
    // The process-wide expected-book write gate shared with SeriesController: the author refresh
    // and the series refresh write the SAME unified expected-books rows (one row serves an
    // author's bibliography and its series' roster), so a per-controller semaphore could not stop
    // an author refresh from racing a series refresh into a read-then-upsert-then-prune on the
    // same rows. All three endpoints reach
    // IUpcomingReleaseService.RefreshAuthorRosterAsync/RefreshAllAuthorRostersAsync (and the
    // match endpoint runs that refresh as well) under this one gate, so two concurrent roster
    // mutations - of either scope - are impossible; a busy gate returns 409 immediately, exactly
    // like the fire-and-forget endpoints, rather than parking the request thread.
    private readonly IExpectedBookWriteGate _expectedBookWriteGate;

    public const string RefreshAllOperationKey = "author-roster-refresh-all";

    private readonly IAudiobookRepository _audiobookRepo;
    private readonly IPersonRepository _personRepo;
    private readonly IGenreRepository _genreRepo;
    private readonly ISeriesService _seriesService;
    private readonly IUpcomingReleaseService _upcomingReleaseService;
    private readonly IAuthorReconciliationProvider _authorReconciliation;
    private readonly IAuthorConsistencyIssueRepository _authorConsistencyIssueRepository;
    private readonly IPendingAuthorRefreshRepository _pendingAuthorRefreshRepository;
    private readonly IEnumerable<IScraper> _scrapers;
    private readonly ISettingsService _settingsService;
    private readonly ICoverThumbnailService _coverThumbnails;
    private readonly IServiceScopeFactory _serviceScopeFactory;
    private readonly IOperationStatusRegistry _statusRegistry;
    private readonly IHostApplicationLifetime _appLifetime;
    private readonly ILogger<BrowseController> _logger;

    public BrowseController(
        IAudiobookRepository audiobookRepo,
        IPersonRepository personRepo,
        IGenreRepository genreRepo,
        ISeriesService seriesService,
        IUpcomingReleaseService upcomingReleaseService,
        IAuthorReconciliationProvider authorReconciliation,
        IAuthorConsistencyIssueRepository authorConsistencyIssueRepository,
        IPendingAuthorRefreshRepository pendingAuthorRefreshRepository,
        IExpectedBookWriteGate expectedBookWriteGate,
        IEnumerable<IScraper> scrapers,
        ISettingsService settingsService,
        ICoverThumbnailService coverThumbnails,
        IServiceScopeFactory serviceScopeFactory,
        IOperationStatusRegistry statusRegistry,
        IHostApplicationLifetime appLifetime,
        ILogger<BrowseController> logger)
    {
        _audiobookRepo = audiobookRepo;
        _personRepo = personRepo;
        _genreRepo = genreRepo;
        _seriesService = seriesService;
        _upcomingReleaseService = upcomingReleaseService;
        _authorReconciliation = authorReconciliation;
        _authorConsistencyIssueRepository = authorConsistencyIssueRepository;
        _pendingAuthorRefreshRepository = pendingAuthorRefreshRepository;
        _expectedBookWriteGate = expectedBookWriteGate;
        _scrapers = scrapers;
        _settingsService = settingsService;
        _coverThumbnails = coverThumbnails;
        _serviceScopeFactory = serviceScopeFactory;
        _statusRegistry = statusRegistry;
        _appLifetime = appLifetime;
        _logger = logger;
    }

    /// <summary>
    /// The metadata source names available to filter by (whichever scrapers are actually
    /// registered - see AudiobookManager.Scraping.DependencyInjection - not a hardcoded list), so
    /// the book/author/series source filter dropdowns never offer a source this deployment cannot
    /// produce, plus the synthetic "Unsupported" bucket every one of those filters also offers.
    /// </summary>
    [HttpGet("filter-options")]
    public async Task<BrowseFilterOptionsDto> GetFilterOptions()
    {
        var sources = Domain.MetadataSourceOrder.Sort(
                _scrapers.Select(s => s.SourceName).Distinct(),
                await _settingsService.GetMetadataSourceOrder())
            .Append(BookSummaryFilter.UnsupportedSource)
            .ToList();

        var genres = await _genreRepo.GetAllGenreNamesAsync();
        var languages = await _audiobookRepo.GetAllLanguagesAsync();

        return new BrowseFilterOptionsDto(
            sources, genres, languages,
            ToOptionDtos(QueueState.ForBooks), ToOptionDtos(QueueState.ForSeries), ToOptionDtos(QueueState.ForAuthors));
    }

    private static List<QueueStateOptionDto> ToOptionDtos(IEnumerable<QueueStateOption> options) =>
        options.Select(o => new QueueStateOptionDto(o.Value, o.Label)).ToList();

    [HttpGet("audiobooks")]
    public async Task<ActionResult<PaginatedResult<AudiobookSummaryDto>>> GetAudiobooks(
        int limit = 20, int offset = 0,
        [FromQuery] List<string>? sources = null,
        [FromQuery] List<string>? genres = null,
        [FromQuery] List<string>? languages = null,
        [FromQuery] int? minDurationInSeconds = null,
        [FromQuery] int? maxDurationInSeconds = null,
        [FromQuery] List<string>? qualifiers = null,
        [FromQuery] DateTime? refreshedAfter = null,
        [FromQuery] DateTime? refreshedBefore = null,
        [FromQuery] bool? neverRefreshed = null,
        [FromQuery] List<string>? queueStates = null,
        [FromQuery] bool? multipleAuthors = null,
        [FromQuery] bool? hasMainAuthor = null,
        [FromQuery] string? sortBy = null,
        [FromQuery] string? sortDir = null)
    {
        if (!TryParseBookSort(sortBy, sortDir, out var sort, out var sortError))
        {
            return this.InvalidRequest(sortError!);
        }

        var filter = new BookSummaryFilter(sources, genres, languages, minDurationInSeconds, maxDurationInSeconds, qualifiers, refreshedAfter, refreshedBefore, neverRefreshed, queueStates, multipleAuthors, hasMainAuthor);
        var (items, total) = await _audiobookRepo.GetAllAsync(limit, offset, filter.IsEmpty ? null : filter, sort);
        var dtos = items.Select(MapToSummaryDto).ToList();
        return new PaginatedResult<AudiobookSummaryDto>(dtos.Count, total, dtos);
    }

    /// <summary>
    /// Parses the book lists' <c>sortBy</c>/<c>sortDir</c>; a null <paramref name="sort"/> with a
    /// true result means "no sort requested" (the list keeps its default order).
    /// </summary>
    private static bool TryParseBookSort(string? sortBy, string? sortDir, out BookSort? sort, out string? error)
    {
        sort = null;
        if (!ListSortParser.TryParse<BookSortKey>(sortBy, sortDir, out var parsed, out error))
        {
            return false;
        }

        sort = parsed is null ? null : new BookSort(parsed.Value.Key, parsed.Value.Descending);
        return true;
    }

    [HttpGet("library-search")]
    public async Task<LibrarySearchResultDto> SearchLibrary([FromQuery] string q, int limit = 5)
    {
        if (string.IsNullOrWhiteSpace(q))
        {
            return new LibrarySearchResultDto([], [], []);
        }

        var (books, _) = await _audiobookRepo.SearchAsync(
            q, limit, 0, includeTotal: false, includeNarratorsAndGenres: false);
        var (authors, _) = await _personRepo.SearchAuthorSummariesAsync(q, limit, 0);
        var (series, _) = await _audiobookRepo.SearchSeriesAsync(q, limit, 0);

        // No client-side re-ranking: the repositories now rank prefix matches in SQL, before
        // their LIMIT, so the rows that arrive are already the best ones in the right order. The
        // old RankByRelevance pass also compared with a plain OrdinalIgnoreCase StartsWith,
        // which is not accent-insensitive - it demoted a "René" row that had correctly
        // prefix-matched a "Rene" query.
        var bookHits = books
            .Select(a => new LibraryBookHitDto(
                a.Id,
                a.BookName,
                a.Subtitle,
                a.Authors.Select(p => p.Name).ToList(),
                a.PrimarySeries?.SeriesName,
                a.Year,
                a.CoverFilePath,
                QualifierColumn.Parse(a.Qualifiers)))
            .ToList();

        var authorHits = authors
            .Select(p => new LibraryAuthorHitDto(p.Id, p.Name, p.BookCount))
            .ToList();

        var seriesHits = series
            .Select(s => new LibrarySeriesHitDto(s.Series, s.BookCount))
            .ToList();

        return new LibrarySearchResultDto(bookHits, authorHits, seriesHits);
    }

    [HttpGet("audiobooks/search")]
    public async Task<ActionResult<PaginatedResult<AudiobookSummaryDto>>> SearchAudiobooks(
        [FromQuery] string q, int limit = 20, int offset = 0,
        [FromQuery] List<string>? sources = null,
        [FromQuery] List<string>? genres = null,
        [FromQuery] List<string>? languages = null,
        [FromQuery] int? minDurationInSeconds = null,
        [FromQuery] int? maxDurationInSeconds = null,
        [FromQuery] List<string>? qualifiers = null,
        [FromQuery] DateTime? refreshedAfter = null,
        [FromQuery] DateTime? refreshedBefore = null,
        [FromQuery] bool? neverRefreshed = null,
        [FromQuery] List<string>? queueStates = null,
        [FromQuery] bool? multipleAuthors = null,
        [FromQuery] bool? hasMainAuthor = null,
        [FromQuery] string? sortBy = null,
        [FromQuery] string? sortDir = null)
    {
        if (string.IsNullOrWhiteSpace(q))
        {
            return await GetAudiobooks(limit, offset, sources, genres, languages, minDurationInSeconds, maxDurationInSeconds, qualifiers, refreshedAfter, refreshedBefore, neverRefreshed, queueStates, multipleAuthors, hasMainAuthor, sortBy, sortDir);
        }

        if (!TryParseBookSort(sortBy, sortDir, out var sort, out var sortError))
        {
            return this.InvalidRequest(sortError!);
        }

        var filter = new BookSummaryFilter(sources, genres, languages, minDurationInSeconds, maxDurationInSeconds, qualifiers, refreshedAfter, refreshedBefore, neverRefreshed, queueStates, multipleAuthors, hasMainAuthor);
        var (items, total) = await _audiobookRepo.SearchAsync(q, limit, offset, filter: filter.IsEmpty ? null : filter, sort: sort);
        var dtos = items.Select(MapToSummaryDto).ToList();
        return new PaginatedResult<AudiobookSummaryDto>(dtos.Count, total, dtos);
    }

    [HttpGet("authors/search")]
    public async Task<ActionResult<PaginatedResult<AuthorSummaryDto>>> SearchAuthors(
        [FromQuery] string q, int limit = 20, int offset = 0)
    {
        var clampError = ValidateSearchPaging(limit, offset);
        if (clampError != null)
        {
            return clampError;
        }

        if (string.IsNullOrWhiteSpace(q))
        {
            return new PaginatedResult<AuthorSummaryDto>(0, 0, []);
        }

        var (items, total) = await _personRepo.SearchAuthorSummariesAsync(q, limit, offset);
        var dtos = items.Select(ToAuthorSummaryDto).ToList();
        return new PaginatedResult<AuthorSummaryDto>(dtos.Count, total, dtos);
    }

    [HttpGet("series/search")]
    public async Task<ActionResult<PaginatedResult<LibrarySeriesHitDto>>> SearchSeries(
        [FromQuery] string q, int limit = 20, int offset = 0)
    {
        var clampError = ValidateSearchPaging(limit, offset);
        if (clampError != null)
        {
            return clampError;
        }

        if (string.IsNullOrWhiteSpace(q))
        {
            return new PaginatedResult<LibrarySeriesHitDto>(0, 0, []);
        }

        var (items, total) = await _audiobookRepo.SearchSeriesAsync(q, limit, offset);
        var dtos = items.Select(s => new LibrarySeriesHitDto(s.Series, s.BookCount)).ToList();
        return new PaginatedResult<LibrarySeriesHitDto>(dtos.Count, total, dtos);
    }

    /// <summary>
    /// Shared limit/offset validation for the paged author/series search endpoints. Mirrors the
    /// clamping shape in UrlCleanupController.GetDirtyUrls.
    /// </summary>
    private ObjectResult? ValidateSearchPaging(int limit, int offset)
    {
        if (limit < 1 || limit > PagingLimits.MaxSearchPageSize)
        {
            return Problem(
                detail: $"limit must be between 1 and {PagingLimits.MaxSearchPageSize}.",
                statusCode: StatusCodes.Status400BadRequest,
                title: "Invalid request");
        }

        if (offset < 0 || offset > PagingLimits.MaxSearchOffset)
        {
            return Problem(
                detail: $"offset must be between 0 and {PagingLimits.MaxSearchOffset}.",
                statusCode: StatusCodes.Status400BadRequest,
                title: "Invalid request");
        }

        return null;
    }

    [HttpGet("authors")]
    public async Task<ActionResult<PaginatedResult<AuthorSummaryDto>>> GetAuthors(
        [FromQuery] string? q = null,
        int limit = PagingLimits.DefaultPageSize,
        int offset = 0,
        [FromQuery] bool? followed = null,
        [FromQuery] int? minBookCount = null,
        [FromQuery] int? maxBookCount = null,
        [FromQuery] bool? hasMissingBooks = null,
        [FromQuery] bool? hasUpcomingBooks = null,
        [FromQuery] bool? matched = null,
        [FromQuery] DateTime? refreshedAfter = null,
        [FromQuery] DateTime? refreshedBefore = null,
        [FromQuery] bool? neverRefreshed = null,
        [FromQuery] List<string>? sources = null,
        [FromQuery] List<string>? queueStates = null,
        [FromQuery] string? sortBy = null,
        [FromQuery] string? sortDir = null)
    {
        var clampError = ValidateSearchPaging(limit, offset);
        if (clampError != null)
        {
            return clampError;
        }

        if (!ListSortParser.TryParse<AuthorSortKey>(sortBy, sortDir, out var parsedSort, out var sortError))
        {
            return this.InvalidRequest(sortError!);
        }

        var sort = parsedSort is null ? null : new AuthorSort(parsedSort.Value.Key, parsedSort.Value.Descending);

        if (minBookCount is < 0 || maxBookCount is < 0)
        {
            return this.InvalidRequest("minBookCount and maxBookCount must be zero or greater.");
        }

        if (minBookCount is not null && maxBookCount is not null && minBookCount > maxBookCount)
        {
            return this.InvalidRequest("minBookCount must not be greater than maxBookCount.");
        }

        if (refreshedAfter is not null && refreshedBefore is not null && refreshedAfter > refreshedBefore)
        {
            return this.InvalidRequest("refreshedAfter must not be after refreshedBefore.");
        }

        var filter = new AuthorSummaryFilter(
            followed, minBookCount, maxBookCount, hasMissingBooks, hasUpcomingBooks, matched,
            refreshedAfter, refreshedBefore, neverRefreshed, sources, queueStates);

        // HasMissingBooks/HasUpcomingBooks depend on the fuzzy roster reconciliation, which this
        // controller already holds a provider for (the author detail page's missing-books
        // section uses the same one) - resolved into a restricting id set before the paged SQL
        // query runs, exactly like SeriesService does for the series list. Only computed when the
        // caller actually asks for one of these two filters. A librarian past the bulk
        // classification's bounded read cannot be classified safely - the provider reports the
        // refusal and the missing/upcoming filter is skipped (the rest of the filters still
        // apply) rather than applied to a truncated set.
        IReadOnlyCollection<long>? restrictToIds = null;
        IReadOnlyCollection<long>? excludeIds = null;
        IReadOnlyDictionary<long, int>? sortCounts = null;
        var sortNeedsReconciliation = sort?.Key is AuthorSortKey.MissingBooks or AuthorSortKey.UpcomingBooks;
        if (filter.NeedsReconciliation || sortNeedsReconciliation)
        {
            // One classification serves both the filter and the missing/upcoming sort.
            var bulk = await _authorReconciliation.GetBulkMissingOrUpcomingAuthorIdsAsync();
            if (bulk.Refused)
            {
                _logger.LogWarning(
                    "Skipping the missing/upcoming-book author filter and sort: the unified expected-book roster exceeds the bounded bulk classification's reference cap.");
            }
            else
            {
                sortCounts = sort?.Key == AuthorSortKey.UpcomingBooks ? bulk.UpcomingCounts : bulk.MissingCounts;

                HashSet<long>? include = null;
                var exclude = new HashSet<long>();

                if (hasMissingBooks == true)
                {
                    include = bulk.HasMissingBooks;
                }
                else if (hasMissingBooks == false)
                {
                    exclude.UnionWith(bulk.HasMissingBooks);
                }

                if (hasUpcomingBooks == true)
                {
                    include = include is null ? bulk.HasUpcomingBooks : include.Intersect(bulk.HasUpcomingBooks).ToHashSet();
                }
                else if (hasUpcomingBooks == false)
                {
                    exclude.UnionWith(bulk.HasUpcomingBooks);
                }

                restrictToIds = include;
                excludeIds = exclude.Count > 0 ? exclude : null;
            }
        }

        var search = string.IsNullOrWhiteSpace(q) ? null : q!.Trim();
        var (items, total) = await _personRepo.GetAuthorSummariesPagedAsync(
            search, limit, offset, filter.IsEmpty ? null : filter, restrictToIds, excludeIds, sort, sortCounts);
        var dtos = items.Select(ToAuthorSummaryDto).ToList();
        return new PaginatedResult<AuthorSummaryDto>(dtos.Count, total, dtos);
    }

    [HttpGet("authors/{authorId}")]
    public async Task<ActionResult<AuthorDetailDto>> GetAuthorDetail(
        long authorId,
        int seriesLimit = PagingLimits.DefaultPageSize,
        int seriesOffset = 0,
        int standaloneLimit = PagingLimits.DefaultPageSize,
        int standaloneOffset = 0,
        [FromQuery] bool includeMissingSeries = false,
        [FromQuery] int missingSeriesLimit = PagingLimits.DefaultPageSize,
        [FromQuery] int missingSeriesOffset = 0,
        // The standalone-books section's text search and BookSummaryFilter (Bug 8 unification):
        // the same fields the whole-library book list and the series detail's owned section
        // accept, scoped to this author's standalone (non-series) books only.
        [FromQuery] string? q = null,
        [FromQuery] List<string>? sources = null,
        [FromQuery] List<string>? genres = null,
        [FromQuery] List<string>? languages = null,
        [FromQuery] int? minDurationInSeconds = null,
        [FromQuery] int? maxDurationInSeconds = null,
        [FromQuery] List<string>? qualifiers = null,
        [FromQuery] DateTime? refreshedAfter = null,
        [FromQuery] DateTime? refreshedBefore = null,
        [FromQuery] bool? neverRefreshed = null,
        [FromQuery] List<string>? queueStates = null,
        [FromQuery] bool? multipleAuthors = null,
        [FromQuery] bool? hasMainAuthor = null)
    {
        var clampError = ValidateSearchPaging(seriesLimit, seriesOffset)
            ?? ValidateSearchPaging(standaloneLimit, standaloneOffset)
            ?? ValidateSearchPaging(missingSeriesLimit, missingSeriesOffset);
        if (clampError != null)
        {
            return clampError;
        }

        // The series section pages by page number, computed from the offset; a non-multiple
        // offset would silently truncate. seriesLimit is already validated to be >= 1 above.
        if (seriesOffset % seriesLimit != 0)
        {
            return this.InvalidRequest("seriesOffset must be a multiple of seriesLimit.");
        }

        // Three narrow queries rather than one that materializes the author's entire catalogue:
        // the series section runs through the same overview pipeline as /library/series (so its
        // entries carry match state, authors and owned/missing counts), scoped to this author's
        // series values; the standalone books are paged straight from SQL.
        var author = await _personRepo.GetAuthorSummaryAsync(authorId);
        if (author == null)
        {
            return NotFound();
        }

        var seriesPage = await _seriesService.GetSeriesOverviewPageAsync(
            page: seriesOffset / seriesLimit,
            pageSize: seriesLimit,
            search: null,
            matched: null,
            authorId: authorId);
        var standaloneFilter = new BookSummaryFilter(sources, genres, languages, minDurationInSeconds, maxDurationInSeconds, qualifiers, refreshedAfter, refreshedBefore, neverRefreshed, queueStates, multipleAuthors, hasMainAuthor);
        var (standalone, standaloneTotal) = await _audiobookRepo.GetStandaloneBooksByAuthorAsync(
            authorId, standaloneLimit, standaloneOffset,
            string.IsNullOrWhiteSpace(q) ? null : q.Trim(),
            standaloneFilter.IsEmpty ? null : standaloneFilter);

        var summary = ToAuthorSummaryDto(author);
        var seriesDtos = seriesPage.Items.Select(SeriesOverviewMapper.ToDto).ToList();
        var standaloneDtos = standalone.Select(MapToSummaryDto).ToList();

        // The Hardcover-match/LastRefreshedAt fields live on the tracked Person row, like
        // GetAuthorMatch above - the cheap AuthorSummaryRow projection this endpoint otherwise
        // reads from doesn't carry them.
        var person = await _personRepo.GetByIdAsync(authorId);
        var reconciliation = await _authorReconciliation.GetReconciliationAsync(
            authorId, includeMissingSeries);

        // The missing-series groups are computed (capped per author by the reconciliation
        // provider) only when the caller asks for them and then sliced into one page here, so a
        // call that does not want the section never pays for the reconciliation pass that feeds
        // it, and a call that does want it never receives the whole capped list.
        PaginatedResult<AuthorMissingSeriesDto>? missingSeries = null;
        if (includeMissingSeries)
        {
            var missingSeriesItems = reconciliation.MissingSeries
                .Skip(missingSeriesOffset)
                .Take(missingSeriesLimit)
                .Select(ToMissingSeriesDto)
                .ToList();
            missingSeries = new PaginatedResult<AuthorMissingSeriesDto>(
                missingSeriesItems.Count, reconciliation.MissingSeries.Count, missingSeriesItems);
        }

        return new AuthorDetailDto(
            summary,
            new PaginatedResult<SeriesOverviewDto>(seriesDtos.Count, seriesPage.TotalCount, seriesDtos),
            new PaginatedResult<AudiobookSummaryDto>(standaloneDtos.Count, standaloneTotal, standaloneDtos),
            person?.LastRefreshedAt,
            reconciliation.Missing.Select(ToAuthorExpectedBookDto).ToList(),
            reconciliation.Upcoming.Select(ToAuthorExpectedBookDto).ToList(),
            reconciliation.Ignored.Select(ToAuthorExpectedBookDto).ToList(),
            missingSeries);
    }

    private static AuthorExpectedBookDto ToAuthorExpectedBookDto(AuthorExpectedBookInfo b) =>
        new(b.Id, b.Title, b.Year, b.SourceUrl, b.IsIgnored, b.ReleaseDate,
            b.Position, b.SeriesId, b.SeriesName, b.SourceSeriesName,
            b.SourceName, b.SourceBookId, b.ImageUrl);

    private static AuthorMissingSeriesDto ToMissingSeriesDto(AuthorMissingSeriesInfo m) => new(
        m.SourceName, m.SourceSeriesId, m.SourceSeriesName,
        m.ExpectedCount, m.MissingCount, m.UpcomingCount, m.OwnedCount,
        m.SeriesId, m.SeriesName);

    /// <summary>
    /// Refreshes one author's roster (unified expected books) from their matched source. Mirrors
    /// SeriesController.RefreshSeries, but without the pending-changes review step - an author
    /// refresh writes the unified roster directly (upsert + prune, see
    /// IUpcomingReleaseService.RefreshAuthorRosterAsync).
    ///
    /// Takes the SAME shared <see cref="IExpectedBookWriteGate"/> the bulk sweep below (and every
    /// series-side roster mutation) holds, so a single-author refresh can never run concurrently
    /// with the bulk sweep re-fetching the same author's roster, nor with a series refresh
    /// rewriting the same unified rows - a busy gate returns 409 immediately, exactly
    /// like the fire-and-forget endpoints, rather than parking the request thread.
    /// </summary>
    [HttpPost("authors/{authorId}/refresh")]
    public async Task<ActionResult<AuthorRefreshResultDto>> RefreshAuthor(long authorId)
    {
        if (!_expectedBookWriteGate.TryAcquire())
        {
            return this.ConflictingState("An author-roster refresh is already in progress.", "Operation in progress");
        }

        try
        {
            await _upcomingReleaseService.RefreshAuthorRosterAsync(authorId);
            var person = await _personRepo.GetByIdAsync(authorId);
            return new AuthorRefreshResultDto(true, person?.LastRefreshedAt);
        }
        catch (KeyNotFoundException ex)
        {
            return this.InvalidRequest(ex.Message);
        }
        catch (ArgumentException ex)
        {
            return this.InvalidRequest(ex.Message);
        }
        catch (HardcoverDailyLimitExceededException ex)
        {
            return this.InvalidRequest(ex.Message);
        }
        catch (AuthorNotFoundException ex)
        {
            // The source could not resolve the author (deleted/merged upstream, or an empty
            // transient response) - a caller-side problem with what was matched, not a server
            // failure, and the roster was deliberately left untouched.
            return this.InvalidRequest(ex.Message);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error refreshing roster for author {AuthorId}", authorId);
            return this.UnexpectedError();
        }
        finally
        {
            _expectedBookWriteGate.Release();
        }
    }

    /// <summary>
    /// Refreshes the roster of every matched author, fire-and-forget - mirroring
    /// SeriesController's refresh-all rather than the synchronous single-author refresh above.
    /// This issues one rate-limited request per matched author (burst 5, <=55/min), so a library
    /// with a meaningful number of matched authors can run for minutes; awaiting that on the
    /// request thread would commonly hit a reverse proxy's or browser's timeout while the sweep
    /// kept running server-side. No SignalR progress stream - like
    /// MissingTagsController.StartLanguageBackfill, the client follows it by polling
    /// GET api/operations/author-roster-refresh-all/status. Holds the SAME shared
    /// <see cref="IExpectedBookWriteGate"/> the single-author refresh (and the series roster
    /// mutations) take, so the two can never run concurrently against the same rosters.
    /// </summary>
    [HttpPost("authors/refresh-all")]
    public IActionResult RefreshAllAuthors()
    {
        return BackgroundOperationRunner.Start(
            _expectedBookWriteGate,
            _serviceScopeFactory,
            _logger,
            _statusRegistry,
            RefreshAllOperationKey,
            async sp =>
            {
                var upcomingReleaseService = sp.GetRequiredService<IUpcomingReleaseService>();
                var (processed, succeeded, failed, stopReason) =
                    await upcomingReleaseService.RefreshAllAuthorRostersAsync();

                _logger.LogInformation(
                    "Author-roster refresh-all finished. Processed: {Processed}, Succeeded: {Succeeded}, Failed: {Failed}, StopReason: {StopReason}",
                    processed, succeeded, failed, stopReason ?? "(none)");
            },
            () => Task.CompletedTask,
            _appLifetime.ApplicationStopping);
    }

    /// <summary>
    /// One page of authors whose most recent roster refresh (single or bulk) failed, newest
    /// first - the author-scoped counterpart to SeriesController's series issue list. An author
    /// drops off this list the moment a refresh of it succeeds; retrying is just calling
    /// <see cref="RefreshAuthor"/> again for the same author.
    /// </summary>
    [HttpGet("authors/consistency-issues")]
    public async Task<ActionResult<AuthorConsistencyIssuePageDto>> GetAuthorConsistencyIssues(
        [FromQuery] int page = 0,
        [FromQuery] int pageSize = PagingLimits.DefaultPageSize)
    {
        if (page < 0)
        {
            return this.InvalidRequest("page must be zero or greater.");
        }

        if (pageSize < 1 || pageSize > PagingLimits.MaxPageSize)
        {
            return this.InvalidRequest($"pageSize must be between 1 and {PagingLimits.MaxPageSize}.");
        }

        var skip = (long)page * pageSize;
        if (skip > PagingLimits.MaxPageOffset)
        {
            return this.InvalidRequest($"page and pageSize together may not skip more than {PagingLimits.MaxPageOffset} issues.");
        }

        var (issues, totalCount) = await _authorConsistencyIssueRepository.GetPageWithAuthorAsync((int)skip, pageSize);

        return Ok(new AuthorConsistencyIssuePageDto(
            issues.Select(i => new AuthorConsistencyIssueDto(i.Id, i.PersonId, i.Person.Name, i.ErrorMessage, i.DetectedAt)).ToList(),
            totalCount));
    }

    /// <summary>
    /// One page of authors whose matched source spells their name differently from the library
    /// (after both follow the library's initials convention), newest fetch first - the author
    /// counterpart to the pending series-refresh list. Rows come from roster refreshes; accepting
    /// one is a rename (<c>POST api/similar-values/rename</c>), dismissing it deletes the row.
    /// </summary>
    [HttpGet("authors/pending-refresh")]
    public async Task<ActionResult<AuthorRefreshPendingPageDto>> GetPendingAuthorRefreshes(
        [FromQuery] int page = 0,
        [FromQuery] int pageSize = PagingLimits.DefaultPageSize)
    {
        if (page < 0)
        {
            return this.InvalidRequest("page must be zero or greater.");
        }

        if (pageSize < 1 || pageSize > PagingLimits.MaxPageSize)
        {
            return this.InvalidRequest($"pageSize must be between 1 and {PagingLimits.MaxPageSize}.");
        }

        var skip = (long)page * pageSize;
        if (skip > PagingLimits.MaxPageOffset)
        {
            return this.InvalidRequest($"page and pageSize together may not skip more than {PagingLimits.MaxPageOffset} pending author names.");
        }

        var (rows, totalCount) = await _pendingAuthorRefreshRepository.GetPageWithAuthorAsync((int)skip, pageSize);
        return Ok(new AuthorRefreshPendingPageDto(rows.Select(ToPendingAuthorDto).ToList(), totalCount));
    }

    /// <summary>The number of authors with a pending name, for the list header badge.</summary>
    [HttpGet("authors/pending-refresh/count")]
    public async Task<ActionResult<int>> GetPendingAuthorRefreshCount() =>
        Ok(await _pendingAuthorRefreshRepository.CountAsync());

    /// <summary>
    /// The pending name for one author, for the author page's review banner. 204 - not 404 - when
    /// there is none: that is the normal state the page polls on every visit, and every non-2xx
    /// response is logged by the browser as a failed request.
    /// </summary>
    [HttpGet("authors/{authorId}/pending-refresh")]
    public async Task<ActionResult<AuthorRefreshPendingDto>> GetPendingAuthorRefresh(long authorId)
    {
        var pending = await _pendingAuthorRefreshRepository.GetByPersonIdAsync(authorId);
        return pending is null ? NoContent() : Ok(ToPendingAuthorDto(pending));
    }

    /// <summary>
    /// Discards the pending name for one author. A no-op success when there is none - the author
    /// is already in the state the caller asked for. The next roster refresh proposes it again if
    /// the source still spells the name differently.
    /// </summary>
    [HttpPost("authors/{authorId}/pending-refresh/dismiss")]
    public async Task<IActionResult> DismissPendingAuthorRefresh(long authorId)
    {
        await _pendingAuthorRefreshRepository.DeleteByPersonIdAsync(authorId);
        return Ok();
    }

    private static AuthorRefreshPendingDto ToPendingAuthorDto(PendingAuthorRefresh pending) => new(
        pending.PersonId,
        pending.Person.Name,
        pending.ProposedName,
        pending.SourceName,
        pending.SourceUrl,
        pending.FetchedAt);

    // Roster entries are addressed by the stable expected-book row id (preferred - the id the
    // unified row keeps across refreshes, so a person with two same-titled entries can ignore the
    // exact row) with the title route kept as the compatibility fallback. Internally the service
    // has id-addressing paths (UpcomingReleaseService.DismissAuthorRosterUpcomingByIdAsync) that
    // avoid the title ambiguity entirely; the title-addressed routes here remain as the
    // compatibility surface, mirroring SeriesController's IgnoreExpectedBook/UnignoreExpectedBook
    // pair on the SAME shared expected-book row the author and series scopes read from, so
    // dismissing here hides the book everywhere.
    [HttpPost("authors/{authorId}/expected-books/ignore")]
    public Task<IActionResult> IgnoreExpectedBook(long authorId, [FromBody] AuthorExpectedBookRefDto dto) =>
        SetExpectedBookIgnored(authorId, dto, true);

    [HttpPost("authors/{authorId}/expected-books/unignore")]
    public Task<IActionResult> UnignoreExpectedBook(long authorId, [FromBody] AuthorExpectedBookRefDto dto) =>
        SetExpectedBookIgnored(authorId, dto, false);

    private async Task<IActionResult> SetExpectedBookIgnored(long authorId, AuthorExpectedBookRefDto? dto, bool ignored)
    {
        // The stable expected-book row id is the preferred addressing; the title route is the
        // compatibility fallback for callers that only carry the natural key.
        if (dto?.Id is not long id)
        {
            if (dto is null || string.IsNullOrWhiteSpace(dto.Title))
            {
                return this.InvalidRequest("Expected book Id or Title is required to identify the expected book.");
            }

            try
            {
                if (ignored)
                {
                    await _upcomingReleaseService.DismissAuthorRosterUpcomingAsync(authorId, dto.Title);
                }
                else
                {
                    await _upcomingReleaseService.RestoreAuthorRosterUpcomingAsync(authorId, dto.Title);
                }

                return Ok();
            }
            catch (KeyNotFoundException)
            {
                return NotFound();
            }
            catch (Exception ex)
            {
                _logger.LogError(ex,
                    "Error setting ignored={Ignored} on expected book (title {Title}) of author {AuthorId}",
                    ignored, dto.Title, authorId);
                return this.UnexpectedError();
            }
        }

        try
        {
            if (ignored)
            {
                await _upcomingReleaseService.DismissAuthorRosterUpcomingByIdAsync(id);
            }
            else
            {
                await _upcomingReleaseService.RestoreAuthorRosterUpcomingByIdAsync(id);
            }

            return Ok();
        }
        catch (KeyNotFoundException)
        {
            return NotFound();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex,
                "Error setting ignored={Ignored} on expected book (id {ExpectedBookId}) of author {AuthorId}",
                ignored, id, authorId);
            return this.UnexpectedError();
        }
    }

    [HttpGet("authors/{authorId}/follow")]
    public async Task<ActionResult<AuthorFollowStatusDto>> GetAuthorFollowStatus(long authorId)
    {
        return new AuthorFollowStatusDto(await _upcomingReleaseService.IsAuthorFollowedAsync(authorId));
    }

    [HttpPost("authors/{authorId}/follow")]
    public async Task<IActionResult> FollowAuthor(long authorId)
    {
        try
        {
            await _upcomingReleaseService.FollowAuthorAsync(authorId);
            return Ok();
        }
        catch (KeyNotFoundException)
        {
            return NotFound();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error following author {AuthorId}", authorId);
            return this.UnexpectedError();
        }
    }

    [HttpDelete("authors/{authorId}/follow")]
    public async Task<IActionResult> UnfollowAuthor(long authorId)
    {
        try
        {
            await _upcomingReleaseService.UnfollowAuthorAsync(authorId);
            return Ok();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error unfollowing author {AuthorId}", authorId);
            return this.UnexpectedError();
        }
    }

    [HttpGet("authors/{authorId}/hardcover-match")]
    public async Task<ActionResult<AuthorMatchStatusDto>> GetAuthorMatch(long authorId)
    {
        var author = await _personRepo.GetAuthorSummaryAsync(authorId);
        if (author is null)
        {
            return NotFound();
        }

        // The author's Hardcover match lives on the tracked Person row, not the read-only
        // AuthorSummaryRow projection - fetched separately since every other author endpoint on
        // this controller intentionally stays on the cheap summary projection.
        var person = await _personRepo.GetByIdAsync(authorId);
        return new AuthorMatchStatusDto(person?.MatchedSourceId, person?.MatchedSourceName, person?.MatchedSourceUrl);
    }

    [HttpGet("authors/{authorId}/hardcover-match-candidates")]
    public async Task<ActionResult<List<AuthorMatchCandidateDto>>> GetAuthorMatchCandidates(long authorId, [FromQuery] string? query = null)
    {
        var author = await _personRepo.GetAuthorSummaryAsync(authorId);
        if (author is null)
        {
            return NotFound();
        }

        try
        {
            var searchTerm = string.IsNullOrWhiteSpace(query) ? author.Name : query!.Trim();
            var candidates = await _upcomingReleaseService.SearchAuthorMatchCandidatesAsync(searchTerm);
            return candidates
                .Select(c => new AuthorMatchCandidateDto(c.SourceId, c.Source, c.Name, c.SourceUrl, c.BookCount))
                .ToList();
        }
        catch (HardcoverDailyLimitExceededException ex)
        {
            // 4xx detail is relayed to the user by design, mirroring SeriesController's refresh
            // action - this message names the cause and the remedy without leaking anything
            // about the environment.
            return this.InvalidRequest(ex.Message);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error fetching Hardcover match candidates for author {AuthorId}", authorId);
            return this.UnexpectedError();
        }
    }

    /// <summary>
    /// Persists the Hardcover match AND refreshes the author's roster under the shared
    /// <see cref="IExpectedBookWriteGate"/>. Returns <see cref="AuthorRefreshResultDto"/> rather
    /// than a bare okay because the two steps have different durability: the match is stored
    /// FIRST, so when the refresh that follows fails - the source's daily budget exhausted, the
    /// source cannot resolve the freshly-supplied id (deleted/merged upstream), or no
    /// author-capable scraper is configured - the request still succeeds with
    /// <c>Success=false</c> and the match stays persisted for the periodic sweep to pick the
    /// roster up on its next tick. The client treats a 200 as "the match was accepted" either
    /// way, invalidating the match/detail/upcoming caches and closing the dialog; only the
    /// refresh's own known failures map to that outcome. The match step failing (unknown author,
    /// malformed payload), a busy gate, or an unexpected error stays a rejection, because in
    /// those cases nothing was persisted.
    /// </summary>
    [HttpPost("authors/{authorId}/hardcover-match")]
    public async Task<ActionResult<AuthorRefreshResultDto>> MatchAuthor(long authorId, [FromBody] MatchAuthorDto? dto)
    {
        if (dto is null || string.IsNullOrWhiteSpace(dto.SourceId) || string.IsNullOrWhiteSpace(dto.SourceName))
        {
            return this.InvalidRequest("SourceId and SourceName are required.");
        }

        // The roster refresh this match immediately triggers shares the SAME
        // <see cref="IExpectedBookWriteGate"/> the single-author refresh and the bulk sweep take,
        // so a match can never race them - or a series-side roster write - into a concurrent
        // upsert/prune of the same unified rows. A busy gate refuses with 409, exactly like the
        // explicit refresh endpoints.
        if (!_expectedBookWriteGate.TryAcquire())
        {
            return this.ConflictingState("An author-roster refresh is already in progress.", "Operation in progress");
        }

        try
        {
            // Persist-first: the match is stored BEFORE the refresh. Only this step's failures
            // reject the request - an author deleted under the dialog, or a malformed call - since
            // the refresh step failing must not look like the match failed.
            try
            {
                await _upcomingReleaseService.MatchAuthorAsync(authorId, dto.SourceId, dto.SourceName, dto.SourceUrl);
            }
            catch (KeyNotFoundException)
            {
                return NotFound();
            }
            catch (ArgumentException ex)
            {
                return this.InvalidRequest(ex.Message);
            }

            // The match is stored at this point, so a refresh failure reports Success=false with a
            // 200 instead of rejecting the request - the UI's "matched" state is true and only the
            // roster scrape did not run (the periodic sweep picks it up on its next tick).
            try
            {
                await _upcomingReleaseService.RefreshAuthorRosterAsync(authorId);
                var person = await _personRepo.GetByIdAsync(authorId);
                return new AuthorRefreshResultDto(true, person?.LastRefreshedAt);
            }
            catch (HardcoverDailyLimitExceededException ex)
            {
                _logger.LogWarning("Roster refresh after matching author {AuthorId} failed: {Message}", authorId, ex.Message);
                return new AuthorRefreshResultDto(false, null);
            }
            catch (AuthorNotFoundException ex)
            {
                // The source could not resolve the freshly-matched author - a caller-side problem
                // with the id they just supplied; the match stays stored and the roster stays
                // untouched (see RefreshAuthor's identical mapping).
                _logger.LogWarning("Roster refresh after matching author {AuthorId} failed: {Message}", authorId, ex.Message);
                return new AuthorRefreshResultDto(false, null);
            }
            catch (ArgumentException ex)
            {
                // e.g. no author-capable scraper is configured - a refresh failure, not a match
                // failure, and the match is already stored.
                _logger.LogWarning("Roster refresh after matching author {AuthorId} failed: {Message}", authorId, ex.Message);
                return new AuthorRefreshResultDto(false, null);
            }
            catch (KeyNotFoundException)
            {
                // The author row vanished between the match and the refresh - effectively a
                // request-level 404, distinct from the refresh failures above.
                return NotFound();
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error matching author {AuthorId} to Hardcover author {SourceId}", authorId, dto.SourceId);
            return this.UnexpectedError();
        }
        finally
        {
            _expectedBookWriteGate.Release();
        }
    }

    [HttpDelete("authors/{authorId}/hardcover-match")]
    public async Task<IActionResult> UnmatchAuthor(long authorId)
    {
        try
        {
            await _upcomingReleaseService.UnmatchAuthorAsync(authorId);
            return Ok();
        }
        catch (KeyNotFoundException)
        {
            return NotFound();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error clearing the Hardcover match for author {AuthorId}", authorId);
            return this.UnexpectedError();
        }
    }

    [HttpGet("audiobooks/{id}")]
    public async Task<ActionResult<AudiobookDetailDto>> GetAudiobookDetail(long id)
    {
        var audiobook = await _audiobookRepo.GetByIdWithIncludesAsync(id);
        if (audiobook == null)
        {
            return NotFound();
        }

        return new AudiobookDetailDto(
            audiobook.Id,
            audiobook.BookName,
            audiobook.Subtitle,
            audiobook.PrimarySeries?.SeriesName,
            audiobook.PrimarySeries?.SeriesPart,
            audiobook.Year,
            audiobook.Authors.Select(p => p.Name).ToList(),
            audiobook.Narrators.Select(p => p.Name).ToList(),
            audiobook.Genres.Select(g => g.Name).ToList(),
            audiobook.Description,
            audiobook.Copyright,
            audiobook.Publisher,
            audiobook.Language,
            audiobook.Rating,
            audiobook.Asin,
            audiobook.Www,
            audiobook.CoverFilePath,
            audiobook.DurationInSeconds,
            audiobook.FileInfoFullPath,
            audiobook.FileInfoFileName,
            audiobook.FileInfoSizeInBytes,
            audiobook.LastMetadataRefreshedAt,
            audiobook.Authors
                .Select(a => new AudiobookAuthorDto(a.Id, a.Name))
                .ToList(),
            QualifierColumn.Parse(audiobook.Qualifiers),
            (SeriesRelationSync.AdditionalOf(audiobook) ?? new List<Domain.SeriesRelation>())
                .Select(r => new SeriesRelationDto { SeriesName = r.Name, SeriesPart = r.Part })
                .ToList(),
            audiobook.SplitTitleOnColon,
            audiobook.MainAuthorName
        );
    }

    /// <param name="size">
    /// Optional longest edge in pixels for a downscaled JPEG (one of <see cref="ICoverThumbnailService.AllowedSizes"/>).
    /// Lists show covers at a few dozen pixels, so they ask for a thumbnail instead of the original.
    /// </param>
    [HttpGet("audiobooks/{id}/cover")]
    /// <param name="cv">
    /// The cover version the list carried (<see cref="AudiobookSummaryDto.CoverVersion"/>). Its
    /// presence means the URL changes whenever the cover does, so the response may be cached for a
    /// year without revalidation. Without it the response is revalidated on every use.
    /// </param>
    public async Task<IActionResult> GetAudiobookCover(
        long id, [FromQuery] int? size, [FromQuery] long? cv, CancellationToken cancellationToken)
    {
        if (size is not null && !_coverThumbnails.AllowedSizes.Contains(size.Value))
            return this.InvalidRequest(
                $"size must be one of: {string.Join(", ", _coverThumbnails.AllowedSizes)}.");

        var coverFilePath = await _audiobookRepo.GetCoverFilePathAsync(id);
        if (string.IsNullOrEmpty(coverFilePath) || !System.IO.File.Exists(coverFilePath))
            return NotFound();

        // Without a version in the URL there is no max-age, because a cover is rewritten in place
        // whenever the book is saved and nothing in the URL changes when it is, so a freshness
        // window would serve a stale image for its duration; the ETag/Last-Modified pair makes the
        // repeat request a cheap 304 instead. A version (cv, the file's modified time as the list
        // reported it) only licenses long-lived caching when it is the version of the bytes being
        // served right now: a list loaded before a cover save can request its image afterwards, and
        // then the new picture must not be pinned for a year under the old version's URL.
        void SetCacheControl(DateTimeOffset servedCoverModified) =>
            Response.Headers.CacheControl = cv is not null && cv == servedCoverModified.ToUnixTimeMilliseconds()
                ? "private, max-age=31536000, immutable"
                : "private, no-cache";

        if (size is not null)
        {
            // Null means no thumbnail could be made (unreadable image, cache not writable); the
            // original is served rather than no cover, exactly as before thumbnails existed.
            var thumbnail = await _coverThumbnails.GetOrCreateAsync(id, coverFilePath, size.Value, cancellationToken);
            if (thumbnail is not null)
            {
                // A thumbnail carries its source cover's modified time, so it is versioned the same way.
                SetCacheControl(thumbnail.LastModified);
                return PhysicalFile(
                    thumbnail.Path, thumbnail.MimeType, thumbnail.LastModified,
                    new EntityTagHeaderValue(thumbnail.ETag), enableRangeProcessing: true);
            }
        }

        var mimeType = coverFilePath.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
            ? "image/png"
            : "image/jpeg";

        // Stream the file instead of buffering it, and let the browser revalidate rather than re-download.
        var fullPath = Path.GetFullPath(coverFilePath);
        var lastModified = new DateTimeOffset(System.IO.File.GetLastWriteTimeUtc(fullPath), TimeSpan.Zero);
        var length = new FileInfo(fullPath).Length;
        var entityTag = new EntityTagHeaderValue($"\"{lastModified.ToUnixTimeMilliseconds():x}-{length:x}\"");

        // A request for a thumbnail that ends up here got the full-size original in its place
        // (generation failed, e.g. the cache volume is briefly unwritable). That must never be
        // pinned for a year under the thumbnail's URL, or the browser keeps the big image after
        // generation recovers: only a request for the original itself may be cached for good.
        if (size is null)
            SetCacheControl(lastModified);
        else
            Response.Headers.CacheControl = "private, no-cache";

        return PhysicalFile(fullPath, mimeType, lastModified, entityTag, enableRangeProcessing: true);
    }

    /// <summary>
    /// Downloads the book's m4b. Addressed by id, so the client never supplies a path. Streamed with
    /// range support (resume/seek) rather than buffered, and sent <c>private, no-cache</c> (the browser
    /// revalidates on every use): the file is rewritten in place whenever the book is saved.
    /// </summary>
    /// <remarks>
    /// Known, accepted limitation: this does not take the per-book save gate. A save rewrites the m4b's
    /// tags in place, so a download that overlaps one can receive a partially rewritten file, and a
    /// resumed download can stitch ranges from either side of a rewrite. Closing it would mean holding
    /// the gate for the whole response stream, blocking saves of the book for the length of a large
    /// download, and a 409 checked at the top of the action would not close it.
    /// </remarks>
    [HttpGet("audiobooks/{id}/file")]
    public async Task<IActionResult> DownloadAudiobookFile(long id)
    {
        var filePath = await _audiobookRepo.GetAudiobookFilePathAsync(id);
        if (string.IsNullOrEmpty(filePath))
            return NotFound();

        var fullPath = Path.GetFullPath(filePath);

        // One FileInfo for the existence check, length and modified time, so a book relocated
        // between separate stats cannot turn into a 500.
        FileInfo info;
        DateTimeOffset lastModified;
        long length;
        try
        {
            info = new FileInfo(fullPath);
            if (!info.Exists)
                return MissingFileProblem();
            lastModified = new DateTimeOffset(info.LastWriteTimeUtc, TimeSpan.Zero);
            length = info.Length;
        }
        catch (IOException)
        {
            return MissingFileProblem();
        }

        var entityTag = new EntityTagHeaderValue($"\"{lastModified.ToUnixTimeMilliseconds():x}-{length:x}\"");

        Response.Headers.CacheControl = "private, no-cache";
        return PhysicalFile(fullPath, "audio/mp4", info.Name, lastModified, entityTag, enableRangeProcessing: true);
    }

    private ObjectResult MissingFileProblem() => Problem(
        title: "Audiobook file not found",
        detail: "The audiobook's file is missing from disk. Run a library consistency check.",
        statusCode: StatusCodes.Status404NotFound);

    // The series name is a query parameter, not a path segment - see the note on SeriesController
    // for why a free-text m4b tag cannot be addressed in a path.
    [HttpGet("series")]
    public async Task<List<AudiobookSummaryDto>> GetSeriesBooks([FromQuery] string seriesName, [FromQuery] long? authorId)
    {
        var books = await _audiobookRepo.GetBooksBySeriesAsync(seriesName, authorId);
        return books.Select(MapToSummaryDto).ToList();
    }

    private static AudiobookSummaryDto MapToSummaryDto(Database.Models.Audiobook a)
    {
        return new AudiobookSummaryDto(
            a.Id,
            a.BookName,
            a.Subtitle,
            a.PrimarySeries?.SeriesName,
            a.PrimarySeries?.SeriesPart,
            a.Year,
            a.Authors.Select(p => p.Name).ToList(),
            a.Narrators.Select(p => p.Name).ToList(),
            a.Genres.Select(g => g.Name).ToList(),
            a.CoverFilePath,
            a.DurationInSeconds,
            !string.IsNullOrEmpty(a.MatchedSourceName),
            a.MatchedSourceName,
            QualifierColumn.Parse(a.Qualifiers),
            CoverVersion.Of(a.CoverFilePath)
        );
    }

    /// <summary>Maps the repository's AuthorSummaryRow projection to its wire DTO, carrying the match-source fields through to the book/author list badges (mirrors SeriesOverviewMapper for series).</summary>
    private static AuthorSummaryDto ToAuthorSummaryDto(AuthorSummaryRow p) =>
        new(p.Id, p.Name, p.BookCount, p.IsMatched, p.MatchedSourceName);
}
