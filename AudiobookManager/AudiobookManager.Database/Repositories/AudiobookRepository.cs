using System.Linq.Expressions;
using AudiobookManager.Database.Models;
using AudiobookManager.Database.Search;
using AudiobookManager.Database.Sort;
using Microsoft.EntityFrameworkCore;

namespace AudiobookManager.Database.Repositories;
public class AudiobookRepository : IAudiobookRepository
{
    private readonly DatabaseContext _db;

    public AudiobookRepository(DatabaseContext db)
    {
        _db = db;
    }

    public async Task<Audiobook> InsertAudiobook(Audiobook audiobook)
    {
        _db.Add(audiobook);
        await _db.SaveChangesAsync();
        return audiobook;
    }

    /// <summary>
    /// The tracked book at <paramref name="fullPath"/>, if any.
    ///
    /// Path comparison is a property of the file system, not of the string, so it cannot be done
    /// in SQL - SQLite's BINARY collation would treat a case-only difference as a different file
    /// even on Windows/macOS, and it normalizes nothing. This narrows in SQL on the file name
    /// (indexed) and settles it in memory with the caller's own comparison. The Database layer
    /// deliberately has no reference to FileManager, so the predicate comes in rather than being
    /// hard-coded to AudiobookFileHandler.PathsEqual.
    /// </summary>
    public async Task<Audiobook?> GetByFullPathAsync(string fullPath, Func<string, string, bool>? pathsEqual = null)
    {
        var fileName = Path.GetFileName(fullPath);

        // LIKE with no wildcards is an equality test that SQLite evaluates case-insensitively
        // for ASCII, which is what catches a case-only difference on a case-insensitive volume.
        // The escape keeps a literal '_' or '%' in a file name (both common) from turning into
        // a wildcard; a slightly wider candidate set would be harmless - the predicate below
        // still decides - but not a free one.
        var likePattern = LikePatterns.EscapeLikePattern(fileName);

        // Only the id and the path, not the rows: file names are not unique (a library where
        // every file is "audiobook.m4b" is unusual but perfectly legal), and materializing every
        // same-named book - Description blobs and all - to compare one string would be a poor
        // trade for the one row that matches.
        var candidates = await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.FileInfoFileName == fileName
                || EF.Functions.Like(a.FileInfoFileName, likePattern, LikePatterns.EscapeCharacter))
            .Select(a => new { a.Id, a.FileInfoFullPath })
            .ToListAsync();

        var match = pathsEqual is null
            ? candidates.FirstOrDefault(a => string.Equals(a.FileInfoFullPath, fullPath, StringComparison.Ordinal))
            : candidates.FirstOrDefault(a => pathsEqual(a.FileInfoFullPath, fullPath));

        if (match is null)
        {
            return null;
        }

        return await _db.Audiobooks.AsNoTracking().FirstOrDefaultAsync(a => a.Id == match.Id);
    }

    /// <summary>How many books the library tracks. Just the count - no rows materialized.</summary>
    public Task<int> CountAsync() => _db.Audiobooks.AsNoTracking().CountAsync();

    /// <summary>
    /// What the URL cleanup page calls "dirty": a URL BookUrlCleaner.Clean would change. The SQL
    /// mirror has to agree with Clean() in the direction that matters - it must not flag a value
    /// Clean() would leave alone - so a query string or fragment is only "dirty" when it follows a
    /// parseable absolute URL (a scheme separator). A hand-edited scheme-less value like
    /// <c>www.audible.com/pd/X?ref=y</c> fails Uri.TryCreate, Clean() returns it unchanged, and
    /// flagging it anyway would render a card whose struck-through and green URLs are the same
    /// string and keep the list permanently non-empty.
    ///
    /// Clean() also normalizes default ports and scheme/host casing, which this predicate does not
    /// express (rare, and the tool is about tracking parameters) - accepted as a small false-negative
    /// trade-off, asserted by GetDirtyUrlPageAsync tests.
    /// </summary>
    private static readonly Expression<Func<Audiobook, bool>> IsDirtyUrl = a =>
        a.Www != null &&
        a.Www != "" &&
        a.Www.Contains("://") &&
        (a.Www.IndexOf('?') > a.Www.IndexOf("://") || a.Www.IndexOf('#') > a.Www.IndexOf("://"));

    public async Task<(List<DirtyUrlRow> Items, int Total)> GetDirtyUrlPageAsync(int limit, int offset)
    {
        var dirty = _db.Audiobooks
            .AsNoTracking()
            .Where(IsDirtyUrl);

        var total = await dirty.CountAsync();

        // The same total order as GetAllWithIncludesAsync. It has to be total, not just by
        // BookName: SQLite is free to return ties in any order, and two pages ordered only
        // partially can repeat a row and drop another.
        var items = await dirty
            .OrderBy(a => a.BookName).ThenBy(a => a.Id)
            .Skip(offset)
            .Take(limit)
            .Select(a => new DirtyUrlRow(a.Id, a.BookName, a.Authors.Select(p => p.Name).ToList(), a.Www!, a.Qualifiers))
            .ToListAsync();

        return (items, total);
    }

    public async Task<List<string>> GetAllLanguagesAsync()
    {
        var languages = await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.Language != null && a.Language != "")
            .Select(a => a.Language!)
            .Distinct()
            .ToListAsync();

        languages.Sort(StringComparer.InvariantCulture);
        return languages;
    }

    public async Task<(List<Audiobook> Items, int Total)> GetAllAsync(int limit, int offset, BookSummaryFilter? filter = null, BookSort? sort = null)
    {
        var query = _db.Audiobooks
            .AsNoTracking()
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .AsSplitQuery();

        query = ApplyBookSummaryFilter(query, filter);

        query = sort is null
            // BookName is not unique, so it cannot order a page on its own: rows sharing a
            // title have an undefined relative order, which lets the same book appear on two
            // pages (and another be skipped) - and with AsSplitQuery the Skip/Take runs in each
            // of the queries, so they can even disagree about which rows the page contains.
            ? query.OrderBy(a => a.BookName).ThenBy(a => a.Id)
            : ApplyBookSort(query, sort);

        var total = await query.CountAsync();
        var items = await query.Skip(offset).Take(limit).ToListAsync();
        await LoadSeriesRelationsAsync(items);
        return (items, total);
    }

    /// <summary>
    /// Loads the series relations of an already-materialized page of books in one indexed query by
    /// id, instead of an <c>Include</c>. An <c>Include</c> on these list queries is a split query,
    /// which re-runs the whole (LIKE-heavy) filter once per collection; the page is at most a few
    /// dozen rows, so fetching its relations by id costs next to nothing.
    /// </summary>
    private async Task LoadSeriesRelationsAsync(List<Audiobook> books)
    {
        if (books.Count == 0)
        {
            return;
        }

        var ids = books.Select(b => b.Id).ToList();
        var relations = (await _db.AudiobookSeries.AsNoTracking()
                .Where(r => ids.Contains(r.AudiobookId))
                .OrderBy(r => r.SortOrder)
                .ToListAsync())
            .ToLookup(r => r.AudiobookId);
        foreach (var book in books)
        {
            book.SeriesRelations = relations[book.Id].ToList();
        }
    }

    /// <summary>
    /// Ids of the books whose primary series name matches the folded LIKE <paramref name="pattern"/>.
    /// Used as an uncorrelated <c>IN (subquery)</c>, which SQLite evaluates once, instead of a
    /// correlated <c>EXISTS</c> that would run per scanned book inside the search's OR chain.
    /// </summary>
    private IQueryable<long> PrimarySeriesBookIdsMatching(string pattern) =>
        _db.AudiobookSeries
            .Where(r => r.IsPrimary && EF.Functions.Like(r.SeriesNameFolded, pattern, LikePatterns.EscapeCharacter))
            .Select(r => r.AudiobookId);

    /// <summary>
    /// The same accent-folded free-text match <see cref="SearchAsync"/> applies (book name,
    /// subtitle, series, author name, description - OR'd, all folded), reused by the series-owned
    /// and author-standalone owned-book pages so a scoped list's search box behaves exactly like
    /// the whole-library one. A null/blank <paramref name="search"/> applies no constraint.
    /// </summary>
    private IQueryable<Audiobook> ApplyOwnedBookTextSearch(IQueryable<Audiobook> query, string? search)
    {
        if (string.IsNullOrWhiteSpace(search))
        {
            return query;
        }

        var folded = AccentFolding.FoldPlain(search);
        var pattern = $"%{LikePatterns.EscapeLikePattern(folded)}%";
        var primarySeriesMatches = PrimarySeriesBookIdsMatching(pattern);

        return query.Where(a =>
            EF.Functions.Like(a.BookNameFolded, pattern, LikePatterns.EscapeCharacter) ||
            EF.Functions.Like(a.SubtitleFolded, pattern, LikePatterns.EscapeCharacter) ||
            primarySeriesMatches.Contains(a.Id) ||
            a.Authors.Any(p => EF.Functions.Like(p.NameFolded, pattern, LikePatterns.EscapeCharacter)) ||
            EF.Functions.Like(a.DescriptionFolded, pattern, LikePatterns.EscapeCharacter)
        );
    }

    /// <summary>
    /// Orders by the user's chosen key, always finishing with the title and id so the order is
    /// total (a paged query needs that - see <see cref="GetAllAsync"/>). A book missing the key's
    /// value (no duration, never refreshed) sorts first ascending and last descending; the series
    /// key keeps series-less books last in both directions.
    /// </summary>
    private IQueryable<Audiobook> ApplyBookSort(IQueryable<Audiobook> query, BookSort sort)
    {
        var desc = sort.Descending;
        IOrderedQueryable<Audiobook> ordered;
        switch (sort.Key)
        {
            case BookSortKey.Title:
                ordered = desc ? query.OrderByDescending(a => a.BookName) : query.OrderBy(a => a.BookName);
                return ordered.ThenBy(a => a.Id);
            case BookSortKey.Year:
                ordered = desc ? query.OrderByDescending(a => a.Year) : query.OrderBy(a => a.Year);
                break;
            case BookSortKey.Duration:
                ordered = desc ? query.OrderByDescending(a => a.DurationInSeconds) : query.OrderBy(a => a.DurationInSeconds);
                break;
            case BookSortKey.LastRefreshed:
                ordered = desc ? query.OrderByDescending(a => a.LastMetadataRefreshedAt) : query.OrderBy(a => a.LastMetadataRefreshedAt);
                break;
            case BookSortKey.Series:
                var primary = _db.AudiobookSeries.AsNoTracking().Where(r => r.IsPrimary);
                var withoutSeries = query.OrderBy(a => !primary.Any(r => r.AudiobookId == a.Id));
                ordered = desc
                    ? withoutSeries
                        .ThenByDescending(a => primary.Where(r => r.AudiobookId == a.Id).Select(r => r.SeriesName).FirstOrDefault())
                        .ThenByDescending(a => SeriesPartSortKey.Key(primary.Where(r => r.AudiobookId == a.Id).Select(r => r.SeriesPart).FirstOrDefault()))
                    : withoutSeries
                        .ThenBy(a => primary.Where(r => r.AudiobookId == a.Id).Select(r => r.SeriesName).FirstOrDefault())
                        .ThenBy(a => SeriesPartSortKey.Key(primary.Where(r => r.AudiobookId == a.Id).Select(r => r.SeriesPart).FirstOrDefault()));
                break;
            default:
                throw new ArgumentOutOfRangeException(nameof(sort));
        }

        return ordered.ThenBy(a => a.BookName).ThenBy(a => a.Id);
    }

    /// <summary>
    /// Shared narrowing for <see cref="GetAllAsync"/>/<see cref="SearchAsync"/> - every field on
    /// <see cref="BookSummaryFilter"/> is independent, see its doc.
    /// </summary>
    private IQueryable<Audiobook> ApplyBookSummaryFilter(IQueryable<Audiobook> query, BookSummaryFilter? filter)
    {
        if (filter is null || filter.IsEmpty)
        {
            return query;
        }

        if (filter.Sources is { Count: > 0 } sources)
        {
            var wantsUnsupported = sources.Contains(BookSummaryFilter.UnsupportedSource);
            var realSources = sources.Where(s => s != BookSummaryFilter.UnsupportedSource).ToList();

            query = query.Where(a =>
                (realSources.Count > 0 && a.MatchedSourceName != null && realSources.Contains(a.MatchedSourceName))
                || (wantsUnsupported && (a.MatchedSourceName == null || a.MatchedSourceName == "")));
        }

        if (filter.MultipleAuthors is { } multipleAuthors)
        {
            // Counted in SQL off the join table; a book with no authors counts as "single".
            query = multipleAuthors
                ? query.Where(a => a.Authors.Count > 1)
                : query.Where(a => a.Authors.Count <= 1);
        }

        if (filter.HasMainAuthor is { } hasMainAuthor)
        {
            query = hasMainAuthor
                ? query.Where(a => a.MainAuthorId != null)
                : query.Where(a => a.MainAuthorId == null);
        }

        if (filter.QueueStates is { Count: > 0 } queueStates)
        {
            // Where the book sits in the online-metadata review queues (QueueState): a union of the
            // chosen states, NotQueued being "in none of them". Each queue is read as an id
            // subquery (not an Include), so the page query stays a plain filtered scan.
            var wantsNotQueued = queueStates.Contains(QueueState.NotQueued);
            var wantsMatchPending = queueStates.Contains(QueueState.MatchPending);
            var wantsMatchRejected = queueStates.Contains(QueueState.MatchRejected);
            var wantsRefreshPending = queueStates.Contains(QueueState.RefreshPending);

            var anyMatchIds = _db.PendingOnlineMatches.AsNoTracking().Select(m => m.AudiobookId);
            var pendingMatchIds = _db.PendingOnlineMatches.AsNoTracking()
                .Where(m => m.Status == PendingOnlineMatchStatus.Pending)
                .Select(m => m.AudiobookId);
            var rejectedMatchIds = _db.PendingOnlineMatches.AsNoTracking()
                .Where(m => m.Status == PendingOnlineMatchStatus.Rejected)
                .Select(m => m.AudiobookId);
            var pendingRefreshIds = _db.PendingMetadataRefreshes.AsNoTracking().Select(r => r.AudiobookId);

            query = query.Where(a =>
                (wantsMatchPending && pendingMatchIds.Contains(a.Id))
                || (wantsMatchRejected && rejectedMatchIds.Contains(a.Id))
                || (wantsRefreshPending && pendingRefreshIds.Contains(a.Id))
                || (wantsNotQueued && !anyMatchIds.Contains(a.Id) && !pendingRefreshIds.Contains(a.Id)));
        }

        if (filter.Genres is { Count: > 0 } genres)
        {
            query = query.Where(a => a.Genres.Any(g => genres.Contains(g.Name)));
        }

        if (filter.Languages is { Count: > 0 } languages)
        {
            query = query.Where(a => a.Language != null && languages.Contains(a.Language));
        }

        if (filter.Qualifiers is { Count: > 0 } qualifiers)
        {
            // Multi-select is "carries any of the chosen qualifiers"; the synthetic NoQualifier
            // value additionally admits books with none. Tokens are comma-wrapped (see
            // QualifierColumn) so a key never matches as a substring of another.
            var wantsNone = qualifiers.Contains(BookSummaryFilter.NoQualifier);
            var tokens = qualifiers
                .Where(q => q != BookSummaryFilter.NoQualifier)
                .Select(q => QualifierColumn.Token(q.Trim().ToLowerInvariant()))
                .ToList();

            // The OR is built as an expression tree: a closure-captured list's Any(Contains(column))
            // is not something EF Core reliably translates on SQLite.
            var param = Expression.Parameter(typeof(Audiobook), "a");
            var column = Expression.Property(param, nameof(Audiobook.Qualifiers));
            var contains = typeof(string).GetMethod(nameof(string.Contains), new[] { typeof(string) })!;
            Expression? any = wantsNone
                ? Expression.Equal(column, Expression.Constant(string.Empty))
                : null;
            foreach (var token in tokens)
            {
                var match = Expression.Call(column, contains, Expression.Constant(token));
                any = any is null ? match : Expression.OrElse(any, match);
            }

            // Only NoQualifier plus unknown keys -> still a valid (possibly empty) predicate.
            any ??= Expression.Constant(false);
            query = query.Where(Expression.Lambda<Func<Audiobook, bool>>(any, param));
        }

        if (filter.MinDurationInSeconds is not null)
        {
            query = query.Where(a => a.DurationInSeconds != null && a.DurationInSeconds >= filter.MinDurationInSeconds);
        }

        if (filter.MaxDurationInSeconds is not null)
        {
            query = query.Where(a => a.DurationInSeconds != null && a.DurationInSeconds <= filter.MaxDurationInSeconds);
        }

        // Last metadata refresh (Audiobook.LastMetadataRefreshedAt, stamped only by a refresh from
        // the matched source). Same semantics as the series/author filters: NeverRefreshed is
        // true/false on the null-ness of the stamp, After is an inclusive lower bound, and Before
        // is an exclusive upper bound - both exact instants, so the range is [After, Before).
        if (filter.NeverRefreshed == true)
        {
            query = query.Where(a => a.LastMetadataRefreshedAt == null);
        }
        else if (filter.NeverRefreshed == false)
        {
            query = query.Where(a => a.LastMetadataRefreshedAt != null);
        }

        if (filter.RefreshedAfter is not null)
        {
            query = query.Where(a => a.LastMetadataRefreshedAt != null && a.LastMetadataRefreshedAt >= RefreshBounds.ToUtc(filter.RefreshedAfter.Value));
        }

        if (filter.RefreshedBefore is not null)
        {
            var exclusiveUpperBound = RefreshBounds.ToUtc(filter.RefreshedBefore.Value);
            query = query.Where(a => a.LastMetadataRefreshedAt != null && a.LastMetadataRefreshedAt < exclusiveUpperBound);
        }

        return query;
    }

    /// <summary>
    /// <paramref name="includeTotal"/> false makes <c>Total</c> a sentinel <c>0</c>, not a real
    /// count - only meaningful for a caller that never reads it (the type-ahead path below).
    /// <paramref name="includeNarratorsAndGenres"/> false skips those two Includes/the resulting
    /// split query, for a caller that - like that same type-ahead path - only reads
    /// <c>a.Authors</c> from the result.
    /// </summary>
    public async Task<(List<Audiobook> Items, int Total)> SearchAsync(
        string query, int limit, int offset, bool includeTotal = true, bool includeNarratorsAndGenres = true,
        BookSummaryFilter? filter = null, BookSort? sort = null)
    {
        // Fold the query so an unaccented search (e.g. "Rene") still matches an accented value
        // ("René") - SQLite's default BINARY collation, which LIKE uses here, never does that.
        // The columns below are already folded (see BookNameFolded etc. on the Audiobook/Person
        // models - plain columns kept in sync by AccentFoldedColumnsInterceptor) rather than
        // folded per row at query time: wrapping the source column in fold_accents() here, as this
        // used to, cost a callback into managed code for every row scanned, on every OR term, on
        // every keystroke (#1303).
        var folded = AccentFolding.FoldPlain(query);
        // ESCAPEd like every other raw user-pattern LIKE in this repository - a literal '%' or
        // '_' the user typed must match the literal character. The trailing '%' of prefixPattern
        // is the only intentional wildcard (both are added after the escaping).
        var pattern = $"%{LikePatterns.EscapeLikePattern(folded)}%";
        var prefixPattern = $"{LikePatterns.EscapeLikePattern(folded)}%";

        // Authors is unconditional - every caller ranks on it (see the OrderByDescending below)
        // and the type-ahead path renders it. Narrators/Genres are pulled in (as a split query, to
        // avoid the row-multiplication a second and third collection Include would cause combined
        // with Authors) only for a caller that actually reads them: BrowseController.SearchAudiobooks
        // maps every hit through MapToSummaryDto, which does; SearchLibrary's type-ahead only ever
        // reads a.Authors from its hits, so those two Includes plus the split query they force were
        // pure overhead on every keystroke for a value never rendered.
        IQueryable<Audiobook> baseQuery = _db.Audiobooks.AsNoTracking().Include(a => a.Authors);
        if (includeNarratorsAndGenres)
        {
            baseQuery = baseQuery.Include(a => a.Narrators).Include(a => a.Genres.OrderBy(g => g.Name)).AsSplitQuery();
        }

        var primarySeriesMatches = PrimarySeriesBookIdsMatching(pattern);

        var dbQuery = baseQuery
            .Where(a =>
                EF.Functions.Like(a.BookNameFolded, pattern, LikePatterns.EscapeCharacter) ||
                EF.Functions.Like(a.SubtitleFolded, pattern, LikePatterns.EscapeCharacter) ||
                primarySeriesMatches.Contains(a.Id) ||
                a.Authors.Any(p => EF.Functions.Like(p.NameFolded, pattern, LikePatterns.EscapeCharacter)) ||
                EF.Functions.Like(a.DescriptionFolded, pattern, LikePatterns.EscapeCharacter)
            );

        dbQuery = ApplyBookSummaryFilter(dbQuery, filter);

        // An explicit user sort replaces the relevance ranking; without one the ranking below applies.
        if (sort is not null)
        {
            dbQuery = ApplyBookSort(dbQuery, sort);
        }
        else
        {
            dbQuery = dbQuery
                // Rank in SQL, before Skip/Take. Ordering by title alone and ranking the survivors
                // in the controller meant a limit-5 type-ahead kept the five alphabetically-first
                // matches and re-ranked those - so searching "harry" in a library holding "Alex
                // Rider" ... "Harry Potter" never surfaced the one title that actually starts with
                // it. ThenBy(Id) keeps the order total, which a paged split query requires.
                .OrderByDescending(a =>
                    EF.Functions.Like(a.BookNameFolded, prefixPattern, LikePatterns.EscapeCharacter) ||
                    a.Authors.Any(p => EF.Functions.Like(p.NameFolded, prefixPattern, LikePatterns.EscapeCharacter)))
                .ThenBy(a => a.BookName)
                .ThenBy(a => a.Id);
        }

        // The type-ahead path (BrowseController.SearchLibrary) is capped at `limit` and never
        // renders a total, so counting there was a second full execution of the query for a
        // number nothing displays.
        var total = includeTotal ? await dbQuery.CountAsync() : 0;
        var items = await dbQuery.Skip(offset).Take(limit).ToListAsync();
        await LoadSeriesRelationsAsync(items);
        return (items, total);
    }

    public async Task<(List<(string Series, int BookCount)> Items, int Total)> SearchSeriesAsync(string query, int limit, int offset)
    {
        var folded = AccentFolding.FoldPlain(query);
        // ESCAPEd like every other raw user-pattern LIKE in this repository; the trailing '%' of
        // prefixPattern is the only intentional wildcard.
        var pattern = $"%{LikePatterns.EscapeLikePattern(folded)}%";
        var prefixPattern = $"{LikePatterns.EscapeLikePattern(folded)}%";

        var matching = _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesName != "" && EF.Functions.Like(r.SeriesNameFolded, pattern, LikePatterns.EscapeCharacter));

        var total = await matching.Select(r => r.SeriesName).Distinct().CountAsync();

        var rows = await matching
            .GroupBy(r => r.SeriesName)
            .Select(g => new { Series = g.Key, BookCount = g.Count() })
            // Rank before the limit, not after it - see SearchAsync for what ranking the
            // survivors of an alphabetical Take costs.
            .OrderByDescending(g => EF.Functions.Like(AccentFolding.Fold(g.Series), prefixPattern, LikePatterns.EscapeCharacter))
            .ThenBy(g => g.Series)
            .Skip(offset)
            .Take(limit)
            .ToListAsync();

        return (rows.Select(r => (r.Series, r.BookCount)).ToList(), total);
    }

    public async Task<List<Audiobook>> GetBooksBySeriesAsync(string seriesName, long? authorId)
    {
        var query = _db.Audiobooks
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .Include(a => a.SeriesRelations!.OrderBy(r => r.SortOrder))
            .AsSplitQuery()
            .Where(a => a.SeriesRelations!.Any(r => r.SeriesName == seriesName));

        if (authorId.HasValue)
        {
            query = query.Where(a => a.Authors.Any(p => p.Id == authorId.Value));
        }

        // The part is the one this book has IN this series, not the mirrored primary's.
        var ordered = await query
            .Select(a => new
            {
                Book = a,
                Part = a.SeriesRelations!.Where(r => r.SeriesName == seriesName).Select(r => r.SeriesPart).FirstOrDefault(),
            })
            .OrderBy(x => SeriesPartSortKey.Key(x.Part))
            .ThenBy(x => x.Book.Id)
            .ToListAsync();

        return ordered.Select(x => x.Book).ToList();
    }

    public async Task<List<string>> GetAuthorNamesBySeriesAsync(string seriesName)
    {
        var names = await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.SeriesRelations!.Any(r => r.SeriesName == seriesName))
            .SelectMany(a => a.Authors.Select(p => p.Name))
            .Distinct()
            .ToListAsync();

        return names
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(n => n, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    /// <summary>
    /// One page of a series' owned books plus the full total, for the series detail's owned
    /// section. Only the fields that section renders are projected (author/narrator names as
    /// correlated subqueries), and the page is computed in SQL with a total order - series parts
    /// ordered for a reader (numeric parts by value, non-numeric parts after, blank parts last,
    /// via <see cref="SeriesPartSortKey"/>), then the book name, then id - so paging stays stable
    /// while the library grows. This replaced a per-section read of every owned book with its
    /// Genres and Description for a view that shows a page at a time. <paramref name="search"/>
    /// and <paramref name="filter"/> apply the same text search and <see cref="BookSummaryFilter"/>
    /// as the whole-library list, scoped to this series (see <see cref="ApplyOwnedBookTextSearch"/>/
    /// <see cref="ApplyBookSummaryFilter"/>), so the series detail's owned section filters exactly
    /// like the library and author views.
    /// </summary>
    public async Task<(List<SeriesOwnedBookRow> Items, int Total)> GetSeriesOwnedBooksPageAsync(
        string seriesName, int skip, int take, string? search = null, BookSummaryFilter? filter = null)
    {
        var query = _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.SeriesRelations!.Any(r => r.SeriesName == seriesName));

        query = ApplyOwnedBookTextSearch(query, search);
        query = ApplyBookSummaryFilter(query, filter);

        var total = await query.CountAsync();

        var items = await query
            // The sort key handles the tiers: numeric parts by value, non-numeric parts after
            // them, blank parts (null, empty, whitespace-only) last - so the no-longer-needed
            // blank-last branch (SeriesPart == null || Trim() == "" ? 1 : 0) is gone, and a page
            // always shows "1, 2, 3, 17.5, 24" instead of the BINARY-collation "1, 17.5, 2, 24, 3".
            // Ordered by the part this book has in THIS series (its relation row), which is the
            // mirrored primary part only for a book whose primary this series is.
            .Select(a => new
            {
                Book = a,
                Part = a.SeriesRelations!.Where(r => r.SeriesName == seriesName).Select(r => r.SeriesPart).FirstOrDefault(),
            })
            .OrderBy(x => SeriesPartSortKey.Key(x.Part))
            .ThenBy(x => x.Book.BookName)
            .ThenBy(x => x.Book.Id)
            .Skip(skip)
            .Take(take)
            .Select(x => new SeriesOwnedBookRow(
                x.Book.Id,
                x.Book.BookName,
                x.Part,
                x.Book.Year,
                x.Book.Authors.Select(p => p.Name).ToList(),
                x.Book.Narrators.Select(p => p.Name).ToList(),
                x.Book.DurationInSeconds,
                x.Book.CoverFilePath,
                x.Book.MatchedSourceName != null && x.Book.MatchedSourceName != "",
                x.Book.MatchedSourceName,
                x.Book.Qualifiers,
                x.Book.SeriesRelations!.Where(r => r.IsPrimary).Select(r => r.SeriesName).FirstOrDefault()))
            .ToListAsync();

        return (items, total);
    }

    /// <summary>
    /// Every owned book of one series reduced to its (series part, book name, id) keys. The
    /// series detail reconciles a roster against these; the id is needed so an owned book whose
    /// stored part differs from its roster entry's position can be reported (and later fixed).
    /// That reconciliation is cached per series, so this runs only when the cache needs
    /// refilling, and carries nothing the fuzzy matcher does not read - no authors, no entity
    /// graph. Each key carries the series value it was queried under (always the same for the
    /// rows, but an owned key that knows its own series is also usable by the author
    /// reconciliation's series-scoped matching).
    ///
    /// The fetch is bounded to <paramref name="maxKeys"/> + 1 rows and returns whether that bound
    /// was breached, so a pathological owned set is detected without ever materializing (or
    /// transferring) the whole thing; a set at or under the cap comes back complete - the returned
    /// count is then the exact owned count the reconciliation needs, no second query required.
    /// </summary>
    public async Task<(List<SeriesOwnedKey> Keys, bool Overflow)> GetSeriesOwnedKeysAsync(
        string seriesName, int maxKeys)
    {
        var rows = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesName == seriesName)
            .OrderBy(r => r.AudiobookId)
            .Take(maxKeys + 1)
            .Select(r => new { Id = r.AudiobookId, r.SeriesPart, r.Audiobook.BookName })
            .ToListAsync();

        return (rows
            .Select(r => new SeriesOwnedKey(r.Id, r.SeriesPart, r.BookName, seriesName))
            .ToList(), rows.Count > maxKeys);
    }

    /// <summary>
    /// Just the cover path for one book. The cover endpoint used to load the whole entity with
    /// its authors/narrators/genres - three extra split queries - to read this one column.
    /// </summary>
    public async Task<string?> GetCoverFilePathAsync(long id)
    {
        return await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.Id == id)
            .Select(a => a.CoverFilePath)
            .FirstOrDefaultAsync();
    }

    public async Task<string?> GetAudiobookFilePathAsync(long id)
    {
        return await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.Id == id)
            .Select(a => a.FileInfoFullPath)
            .FirstOrDefaultAsync();
    }

    /// <summary>
    /// Every owned book of one author reduced to (series value, series part, book name, id)
    /// keys - the author reconciliation's owned-book input. Spans the author's whole catalogue,
    /// series books included: a series-linked expected entry must be matched against the owned
    /// books of the same local series, and an unmatched source-series entry is best-effort
    /// matched by position/title over everything the author owns. Bounded the same way as
    /// <see cref="GetSeriesOwnedKeysAsync"/>: at most <paramref name="maxKeys"/> + 1 rows, with
    /// the overflow flag telling the caller whether the cap was breached.
    /// </summary>
    public async Task<(List<SeriesOwnedKey> Keys, bool Overflow)> GetOwnedKeysByAuthorAsync(
        long authorId, int maxKeys)
    {
        // One key per (book, series): a standalone book still yields one key with no series, and
        // a book in several series yields one per series, each with its own part.
        var rows = await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.Authors.Any(p => p.Id == authorId) && !a.SeriesRelations!.Any())
            .OrderBy(a => a.Id)
            .Take(maxKeys + 1)
            .Select(a => new { a.Id, Series = (string?)null, SeriesPart = (string?)null, a.BookName })
            .ToListAsync();

        var related = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.Audiobook.Authors.Any(p => p.Id == authorId))
            .OrderBy(r => r.AudiobookId).ThenBy(r => r.SortOrder)
            .Take(maxKeys + 1)
            .Select(r => new { Id = r.AudiobookId, Series = (string?)r.SeriesName, r.SeriesPart, r.Audiobook.BookName })
            .ToListAsync();

        var keys = rows.Concat(related)
            .OrderBy(r => r.Id)
            .Select(r => new SeriesOwnedKey(r.Id, r.SeriesPart, r.BookName, r.Series))
            .ToList();
        return (keys, keys.Count > maxKeys);
    }

    /// <summary>
    /// The batched counterpart of <see cref="GetOwnedKeysByAuthorAsync"/> for the bulk authors-list
    /// filter: every owned book of every person in <paramref name="personIds"/>, reduced to an
    /// <see cref="AuthorOwnedKey"/> (person id + the same series/part/title/id key), fetched in ONE
    /// SQL query - a join through the authors many-to-many via <c>SelectMany</c> - ordered by
    /// <see cref="AuthorOwnedKey.PersonId"/> then audiobook id so the per-author grouping is total
    /// and stable. Bounded like every owned-key read: at most <paramref name="maxTotalKeys"/> + 1
    /// rows, with the overflow flag telling the caller whether the total was breached. Below the
    /// bound every requested person's key set is complete (its count is that person's exact owned
    /// count); past it the caller must not trust the prefix - the flat bound can cut an author's
    /// keys mid-list, so a partial result is a misclassification risk, not a shorter list to use.
    /// </summary>
    public async Task<(List<AuthorOwnedKey> Keys, bool Overflow)> GetOwnedKeysByAuthorsAsync(
        IReadOnlyList<long> personIds, int maxTotalKeys)
    {
        if (personIds.Count == 0)
        {
            return (new List<AuthorOwnedKey>(), false);
        }

        // One key per (book, series), as in GetOwnedKeysByAuthorAsync.
        var standalone = await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.Authors.Any(p => personIds.Contains(p.Id)) && !a.SeriesRelations!.Any())
            .SelectMany(
                a => a.Authors.Where(p => personIds.Contains(p.Id)),
                (a, p) => new { PersonId = p.Id, AudiobookId = a.Id, Series = (string?)null, SeriesPart = (string?)null, BookName = a.BookName })
            .OrderBy(r => r.PersonId)
            .ThenBy(r => r.AudiobookId)
            .Take(maxTotalKeys + 1)
            .ToListAsync();

        var related = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.Audiobook.Authors.Any(p => personIds.Contains(p.Id)))
            .SelectMany(
                r => r.Audiobook.Authors.Where(p => personIds.Contains(p.Id)),
                (r, p) => new { PersonId = p.Id, AudiobookId = r.AudiobookId, Series = (string?)r.SeriesName, r.SeriesPart, r.Audiobook.BookName, r.SortOrder })
            .OrderBy(r => r.PersonId)
            .ThenBy(r => r.AudiobookId)
            .ThenBy(r => r.SortOrder)
            .Take(maxTotalKeys + 1)
            .ToListAsync();

        var keys = standalone
            .Select(r => new AuthorOwnedKey(r.PersonId, r.AudiobookId, r.SeriesPart, r.BookName, r.Series))
            .Concat(related.Select(r => new AuthorOwnedKey(r.PersonId, r.AudiobookId, r.SeriesPart, r.BookName, r.Series)))
            .OrderBy(k => k.PersonId)
            .ThenBy(k => k.Key.AudiobookId)
            .ToList();
        return (keys, keys.Count > maxTotalKeys);
    }

    /// <summary>
    /// One page of the author's books that belong to no series, plus the full total.
    /// <paramref name="search"/> and <paramref name="filter"/> apply the same text search and
    /// <see cref="BookSummaryFilter"/> as the whole-library list, scoped to this author's
    /// standalone books, so the author detail's standalone section filters exactly like the
    /// library and series views.
    /// </summary>
    public async Task<(List<Audiobook> Items, int Total)> GetStandaloneBooksByAuthorAsync(
        long authorId, int limit, int offset, string? search = null, BookSummaryFilter? filter = null)
    {
        var matching = _db.Audiobooks
            .AsNoTracking()
            .Where(a => !a.SeriesRelations!.Any() && a.Authors.Any(p => p.Id == authorId));

        matching = ApplyOwnedBookTextSearch(matching, search);
        matching = ApplyBookSummaryFilter(matching, filter);

        var total = await matching.CountAsync();

        // Ordered in SQL because the query is paged - the documented tradeoff for a paged query
        // is BINARY collation over the name; id is the tiebreaker that makes the order total.
        var books = await matching
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .AsSplitQuery()
            .OrderBy(a => a.BookName)
            .ThenBy(a => a.Id)
            .Skip(offset)
            .Take(limit)
            .ToListAsync();

        await LoadSeriesRelationsAsync(books);
        return (books, total);
    }

    public async Task<Audiobook?> GetByIdWithIncludesAsync(long id)
    {
        return await _db.Audiobooks
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .Include(a => a.SeriesRelations!.OrderBy(r => r.SortOrder))
            .AsSplitQuery()
            .FirstOrDefaultAsync(a => a.Id == id);
    }

    /// <inheritdoc cref="IAudiobookRepository.GetByIdsWithIncludesAsync"/>
    public async Task<List<Audiobook>> GetByIdsWithIncludesAsync(IReadOnlyList<long> ids)
    {
        if (ids.Count == 0)
        {
            return new List<Audiobook>();
        }

        return await _db.Audiobooks
            .AsNoTracking()
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .Include(a => a.SeriesRelations!.OrderBy(r => r.SortOrder))
            .AsSplitQuery()
            .Where(a => ids.Contains(a.Id))
            .OrderBy(a => a.Id)
            .ToListAsync();
    }

    public async Task<List<Audiobook>> GetAllWithIncludesAsync()
    {
        return await _db.Audiobooks
            .AsNoTracking()
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .Include(a => a.SeriesRelations!.OrderBy(r => r.SortOrder))
            .AsSplitQuery()
            .OrderBy(a => a.BookName).ThenBy(a => a.Id)
            .ToListAsync();
    }

    /// <summary>
    /// One page of books missing at least one of the fields the caller selected, plus the total
    /// count of the same filtered set. Unlike the unpaged projection it replaces, the selected
    /// fields' "is missing" predicates are applied as a WHERE clause in SQL (an OR of the
    /// <see cref="Expression{TDelegate}"/>s <paramref name="missingPredicates"/> carries, which
    /// Microsoft.EntityFrameworkCore translates into EXISTS/negated-EXISTS subqueries and blank
    /// checks), so a library where half the books lack a Language tag never sends half the
    /// audiobooks over the wire just to compute a page.
    ///
    /// The page is ordered in SQL, which means BINARY collation over the book name - the
    /// documented tradeoff for a paged query (see the ordering rule in AGENTS.md); Id is the
    /// tiebreaker that makes the order total. <paramref name="search"/> folds accents on the
    /// precomputed <c>BookNameFolded</c> column.
    /// </summary>
    public async Task<(List<MissingTagRow> Items, int Total)> GetMissingTagRowsPageAsync(
        IReadOnlyCollection<Expression<Func<Audiobook, bool>>> missingPredicates,
        string? search,
        int skip,
        int take,
        BookSummaryFilter? filter = null)
    {
        var query = _db.Audiobooks.AsNoTracking();

        // No selected field means no book can be missing one of them - never an unfiltered pass
        // over the whole library (the callers that reach this method always have at least one).
        if (missingPredicates.Count == 0)
        {
            return (new List<MissingTagRow>(), 0);
        }

        query = query.Where(BuildOr(missingPredicates));
        query = ApplyBookSummaryFilter(query, filter);

        if (!string.IsNullOrWhiteSpace(search))
        {
            // ESCAPEd like every other raw user-pattern LIKE in this repository.
            var pattern = $"%{LikePatterns.EscapeLikePattern(AccentFolding.FoldPlain(search!.Trim()))}%";
            query = query.Where(a => EF.Functions.Like(a.BookNameFolded, pattern, LikePatterns.EscapeCharacter));
        }

        // The matching set is answered in SQL before any row is materialized: the total is a
        // COUNT over the filtered query, and only the page's rows are projected (one boolean per
        // taggable field, as EXISTS/negated-EXISTS subqueries in SQL - "non-blank" is a trimmed
        // non-empty value, matching the IsNullOrWhiteSpace predicates MissingTagService.Fields
        // runs against the row). A page never reads a Description-size blob or materializes a
        // collection for a book the page doesn't show.
        var total = await query.CountAsync();

        var items = await query
            .OrderBy(a => a.BookName)
            .ThenBy(a => a.Id)
            .Skip(skip)
            .Take(take)
            .Select(a => new MissingTagRow(
                a.Id,
                a.BookName,
                a.Authors.Select(p => p.Name).ToList(),
                a.Narrators.Select(p => p.Name).ToList(),
                a.Year,
                a.SeriesRelations!.Where(r => r.IsPrimary).Select(r => r.SeriesName).FirstOrDefault(),
                a.SeriesRelations!.Where(r => r.IsPrimary).Select(r => r.SeriesPart).FirstOrDefault(),
                a.CoverFilePath,
                a.DurationInSeconds,
                !string.IsNullOrEmpty(a.MatchedSourceName),
                a.MatchedSourceName,
                a.Authors.Any(p => p.Name != null && p.Name.Trim() != ""),
                a.Narrators.Any(p => p.Name != null && p.Name.Trim() != ""),
                a.Genres.Any(),
                a.BookName == null || a.BookName.Trim() == "",
                a.Year == 0,
                !a.SeriesRelations!.Any(r => r.IsPrimary),
                !a.SeriesRelations!.Any(r => r.IsPrimary && r.SeriesPart != null && r.SeriesPart.Trim() != ""),
                a.Subtitle == null || a.Subtitle.Trim() == "",
                a.Description == null || a.Description.Trim() == "",
                a.Language == null || a.Language.Trim() == "",
                a.CoverFilePath == null || a.CoverFilePath.Trim() == "",
                a.Copyright == null || a.Copyright.Trim() == "",
                a.Publisher == null || a.Publisher.Trim() == "",
                a.Rating == null || a.Rating.Trim() == "",
                a.Asin == null || a.Asin.Trim() == "",
                a.Www == null || a.Www.Trim() == "",
                a.Qualifiers))
            .ToListAsync();

        return (items, total);
    }

    /// <summary>
    /// OR-combines an arbitrarily long set of <see cref="Expression{TDelegate}"/>s over the same
    /// entity type into one <c>WHERE a OR b OR c</c>. The predicates come from the service (each
    /// field's "is missing" test), so they cannot be handed to EF as a compiled delegate - it can
    /// only translate expression trees. Every predicate's parameter is rebound to one shared
    /// parameter so the subtree EF sees is a single lambda, not a call into a closure.
    /// </summary>
    private static Expression<Func<T, bool>> BuildOr<T>(IReadOnlyCollection<Expression<Func<T, bool>>> predicates)
    {
        var parameter = Expression.Parameter(typeof(T), "v");
        var body = predicates
            .Select(predicate => new ParameterRebinder(predicate.Parameters[0], parameter).Visit(predicate.Body))
            .Aggregate(Expression.OrElse);

        return Expression.Lambda<Func<T, bool>>(body, parameter);
    }

    private sealed class ParameterRebinder : ExpressionVisitor
    {
        private readonly ParameterExpression _from;
        private readonly ParameterExpression _to;

        public ParameterRebinder(ParameterExpression from, ParameterExpression to)
        {
            _from = from;
            _to = to;
        }

        protected override Expression VisitParameter(ParameterExpression node) =>
            node == _from ? _to : base.VisitParameter(node);
    }

    public async Task<List<SeriesGroupingBook>> GetSeriesGroupingDataAsync()
    {
        var rows = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesName != "")
            .Select(r => new
            {
                Series = r.SeriesName,
                r.SeriesPart,
                r.Audiobook.BookName,
                Authors = r.Audiobook.Authors.Select(p => p.Name).ToList(),
            })
            .ToListAsync();

        return rows
            .Select(r => new SeriesGroupingBook(r.Series, r.SeriesPart, r.BookName, r.Authors))
            .ToList();
    }

    /// <summary>
    /// <see cref="GetSeriesGroupingDataAsync()"/> bounded to one page of series values. The
    /// unbounded variant materialized every audiobook row in the library - Authors included - to
    /// build the overview the Series page has to render per series; paging the values first in
    /// <see cref="GetSeriesValuesPageAsync"/> and hydrating only that page's books keeps the read
    /// proportional to the rendered rows.
    /// </summary>
    public async Task<List<SeriesGroupingBook>> GetSeriesGroupingDataAsync(List<string> seriesValues)
    {
        if (seriesValues.Count == 0)
        {
            return new List<SeriesGroupingBook>();
        }

        var rows = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => seriesValues.Contains(r.SeriesName))
            .Select(r => new
            {
                Series = r.SeriesName,
                r.SeriesPart,
                r.Audiobook.BookName,
                Authors = r.Audiobook.Authors.Select(p => p.Name).ToList(),
            })
            .ToListAsync();

        return rows
            .Select(r => new SeriesGroupingBook(r.Series, r.SeriesPart, r.BookName, r.Authors))
            .ToList();
    }

    public async Task<(List<string> Items, int Total)> GetSeriesValuesPageAsync(
        string? search, bool? matched, int skip, int take, long? authorId = null,
        SeriesOverviewFilter? filter = null, IReadOnlyCollection<string>? restrictToNames = null,
        SeriesSort? sort = null, IReadOnlyDictionary<string, double>? sortValues = null)
    {
        var folded = string.IsNullOrWhiteSpace(search) ? null : AccentFolding.FoldPlain(search!.Trim());
        // ESCAPEd like every other raw user-pattern LIKE in this repository.
        var pattern = folded is null ? null : $"%{LikePatterns.EscapeLikePattern(folded)}%";

        // Catalog-row-level constraints (followed, refresh date, never-refreshed): a series with
        // no catalog row can never satisfy any of these, so an empty result is correct, not a bug
        // when the library has plenty of unmatched series.
        var catalogNamesQuery = _db.Series.AsNoTracking().AsQueryable();
        if (filter?.Followed is not null)
        {
            var followedNames = _db.SeriesFollows.AsNoTracking().Select(f => f.Series.Name);
            catalogNamesQuery = filter.Followed == true
                ? catalogNamesQuery.Where(s => followedNames.Contains(s.Name))
                : catalogNamesQuery.Where(s => !followedNames.Contains(s.Name));
        }

        if (filter?.NeverRefreshed == true)
        {
            catalogNamesQuery = catalogNamesQuery.Where(s => s.LastRefreshedAt == null);
        }
        else if (filter?.NeverRefreshed == false)
        {
            catalogNamesQuery = catalogNamesQuery.Where(s => s.LastRefreshedAt != null);
        }

        if (filter?.RefreshedAfter is not null)
        {
            catalogNamesQuery = catalogNamesQuery.Where(s => s.LastRefreshedAt != null && s.LastRefreshedAt >= RefreshBounds.ToUtc(filter.RefreshedAfter.Value));
        }

        DateTime? refreshedBeforeExclusive = null;
        if (filter?.RefreshedBefore is not null)
        {
            // Exact instant, exclusive: the range is [RefreshedAfter, RefreshedBefore).
            refreshedBeforeExclusive = RefreshBounds.ToUtc(filter.RefreshedBefore.Value);
            catalogNamesQuery = catalogNamesQuery.Where(s => s.LastRefreshedAt != null && s.LastRefreshedAt < refreshedBeforeExclusive);
        }

        // A series with no catalog row trivially satisfies Followed=false (it has never been
        // followed - following creates the row) and NeverRefreshed=true (it has, quite literally,
        // never been refreshed), but can never satisfy Followed=true, NeverRefreshed=false,
        // RefreshedAfter or RefreshedBefore - all of which need an actual row/date to compare
        // against. Include the no-catalog-row series only when every active catalog-row filter is
        // one of the two trivially-satisfied ones, mirroring how the author list applies
        // Followed=false directly over persons (which have no separate "catalog row" concept).
        HashSet<string>? catalogEligibleNames = null;
        var catalogFilterActive = filter?.Followed is not null || filter?.NeverRefreshed is not null
            || filter?.RefreshedAfter is not null || filter?.RefreshedBefore is not null;
        if (catalogFilterActive)
        {
            var eligibleCatalogNames = await catalogNamesQuery.Select(s => s.Name).ToListAsync();
            catalogEligibleNames = new HashSet<string>(eligibleCatalogNames, StringComparer.Ordinal);

            var noCatalogRowSeriesQualify =
                filter?.Followed != true &&
                filter?.NeverRefreshed != false &&
                filter?.RefreshedAfter is null &&
                filter?.RefreshedBefore is null;
            if (noCatalogRowSeriesQualify)
            {
                var catalogNames = await _db.Series.AsNoTracking().Select(s => s.Name).ToListAsync();
                var catalogNameSet = new HashSet<string>(catalogNames, StringComparer.Ordinal);
                var allBookSeriesNames = await _db.AudiobookSeries.AsNoTracking()
                    .Where(r => r.SeriesName != "")
                    .Select(r => r.SeriesName)
                    .Distinct()
                    .ToListAsync();
                foreach (var name in allBookSeriesNames.Where(n => !catalogNameSet.Contains(n)))
                {
                    catalogEligibleNames.Add(name);
                }
            }
        }

        // Series values come from the relations table, so a book counts under every series it
        // belongs to - not just its primary one.
        var booksQuery = _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesName != "");

        if (authorId.HasValue)
        {
            booksQuery = booksQuery.Where(r => r.Audiobook.Authors.Any(p => p.Id == authorId.Value));
        }

        if (pattern is not null)
        {
            // Mirrors the filter the overview page used to apply client-side: the series value
            // itself, or any author of the series' books, matched accent-insensitively. The
            // precomputed folded column keeps the LIKE off a per-row fold call, like every other
            // search in this repository. The matched condition is inlined (not factored into a
            // helper) because EF can only translate conditions written inline in the lambda.
            booksQuery = booksQuery.Where(r =>
                EF.Functions.Like(r.SeriesNameFolded, pattern, LikePatterns.EscapeCharacter) ||
                r.Audiobook.Authors.Any(p => EF.Functions.Like(p.NameFolded, pattern, LikePatterns.EscapeCharacter)));
        }

        if (matched is not null)
        {
            var wantMatched = matched == true;
            var matchedCatalog = _db.Series
                .AsNoTracking()
                .Where(s => s.MatchedSourceName != null && s.MatchedSourceName != ""
                    && s.MatchedSourceId != null && s.MatchedSourceId != "")
                .Select(s => s.Name);

            booksQuery = booksQuery.Where(r =>
                wantMatched ? matchedCatalog.Contains(r.SeriesName) : !matchedCatalog.Contains(r.SeriesName));
        }

        // "Unsupported" (SeriesOverviewFilter.UnsupportedSource) covers both a catalog row with no
        // MatchedSourceName and a series value with no catalog row at all - !matchedAnyNames.Contains
        // is true for either, mirroring how the `matched` filter above treats "no catalog row" as
        // unmatched.
        var wantsUnsupportedSeriesSource = filter?.Sources?.Contains(SeriesOverviewFilter.UnsupportedSource) == true;
        var realSeriesSources = filter?.Sources?.Where(s => s != SeriesOverviewFilter.UnsupportedSource).ToList()
            ?? new List<string>();

        if (filter?.Sources is { Count: > 0 })
        {
            var sourceMatchedNames = _db.Series
                .AsNoTracking()
                .Where(s => s.MatchedSourceName != null && realSeriesSources.Contains(s.MatchedSourceName))
                .Select(s => s.Name);
            var matchedAnyNames = _db.Series
                .AsNoTracking()
                .Where(s => s.MatchedSourceName != null && s.MatchedSourceName != "")
                .Select(s => s.Name);

            booksQuery = booksQuery.Where(r =>
                (realSeriesSources.Count > 0 && sourceMatchedNames.Contains(r.SeriesName))
                || (wantsUnsupportedSeriesSource && !matchedAnyNames.Contains(r.SeriesName)));
        }

        // The review-queue filter (QueueState): a series sits in a queue by name (a pending roster
        // refresh is keyed by the series value) or through its catalog row (a failed refresh).
        // Applied to both halves of the value space below - owned values and catalog-only rows.
        var seriesQueueStates = filter?.QueueStates is { Count: > 0 } chosenQueueStates ? chosenQueueStates : null;
        var seriesWantsNotQueued = seriesQueueStates?.Contains(QueueState.NotQueued) == true;
        var seriesWantsRefreshPending = seriesQueueStates?.Contains(QueueState.RefreshPending) == true;
        var seriesWantsRefreshFailed = seriesQueueStates?.Contains(QueueState.RefreshFailed) == true;
        var seriesRefreshPendingNames = _db.PendingSeriesRefreshes.AsNoTracking().Select(p => p.SeriesName);
        var seriesRefreshFailedNames = _db.SeriesConsistencyIssues.AsNoTracking().Select(i => i.Series.Name);

        if (seriesQueueStates is not null)
        {
            booksQuery = booksQuery.Where(r =>
                (seriesWantsRefreshPending && seriesRefreshPendingNames.Contains(r.SeriesName))
                || (seriesWantsRefreshFailed && seriesRefreshFailedNames.Contains(r.SeriesName))
                || (seriesWantsNotQueued
                    && !seriesRefreshPendingNames.Contains(r.SeriesName)
                    && !seriesRefreshFailedNames.Contains(r.SeriesName)));
        }

        if (filter?.MinOwnedBooks is not null || filter?.MaxOwnedBooks is not null)
        {
            // Owned count is evaluated over every book of the series regardless of the other
            // per-book filters above (search/authorId narrow WHICH series values are candidates,
            // not what counts as "owned" for one) - a raw grouped count over the whole table,
            // restricted to the candidate names once they're known below.
            var countedNames = await _db.AudiobookSeries.AsNoTracking()
                .Where(r => r.SeriesName != "")
                .GroupBy(r => r.SeriesName)
                .Select(g => new { Series = g.Key, Count = g.Count() })
                .Where(g => (filter.MinOwnedBooks == null || g.Count >= filter.MinOwnedBooks)
                    && (filter.MaxOwnedBooks == null || g.Count <= filter.MaxOwnedBooks))
                .Select(g => g.Series)
                .ToListAsync();
            var countedNameSet = new HashSet<string>(countedNames, StringComparer.Ordinal);
            booksQuery = booksQuery.Where(r => countedNameSet.Contains(r.SeriesName));
        }

        if (catalogEligibleNames is not null)
        {
            booksQuery = booksQuery.Where(r => catalogEligibleNames.Contains(r.SeriesName));
        }

        if (restrictToNames is not null)
        {
            booksQuery = booksQuery.Where(r => restrictToNames.Contains(r.SeriesName));
        }

        var fromBooks = booksQuery.Select(r => r.SeriesName).Distinct();

        // An author scope is answered entirely from that author's books - a catalog row whose
        // value no longer appears on any audiobook is not a series the author owns. The distinct
        // value is still unique within the set, so ordering by the value alone keeps every page
        // stable.
        var customSort = sort is not null && !(sort.Key == SeriesSortKey.Name && !sort.Descending);

        if (authorId.HasValue)
        {
            if (customSort)
            {
                return await PageSeriesNamesBySortAsync(fromBooks, sort!, sortValues, skip, take);
            }

            var scopedTotal = await fromBooks.CountAsync();
            var scopedItems = await fromBooks
                .OrderBy(value => value)
                .Skip(skip)
                .Take(take)
                .ToListAsync();

            return (scopedItems, scopedTotal);
        }

        var catalogQuery = _db.Series.AsNoTracking();
        if (pattern is not null)
        {
            catalogQuery = catalogQuery.Where(s => EF.Functions.Like(AccentFolding.Fold(s.Name), pattern, LikePatterns.EscapeCharacter));
        }

        if (matched is not null)
        {
            // Inline rather than factored into a helper: EF can only translate conditions
            // written inline in the lambda.
            catalogQuery = matched == true
                ? catalogQuery.Where(s => s.MatchedSourceName != null && s.MatchedSourceName != ""
                    && s.MatchedSourceId != null && s.MatchedSourceId != "")
                : catalogQuery.Where(s => s.MatchedSourceName == null || s.MatchedSourceName == ""
                    || s.MatchedSourceId == null || s.MatchedSourceId == "");
        }

        if (filter?.Sources is { Count: > 0 })
        {
            catalogQuery = catalogQuery.Where(s =>
                (realSeriesSources.Count > 0 && s.MatchedSourceName != null && realSeriesSources.Contains(s.MatchedSourceName))
                || (wantsUnsupportedSeriesSource && (s.MatchedSourceName == null || s.MatchedSourceName == "")));
        }

        if (seriesQueueStates is not null)
        {
            catalogQuery = catalogQuery.Where(s =>
                (seriesWantsRefreshPending && seriesRefreshPendingNames.Contains(s.Name))
                || (seriesWantsRefreshFailed && seriesRefreshFailedNames.Contains(s.Name))
                || (seriesWantsNotQueued
                    && !seriesRefreshPendingNames.Contains(s.Name)
                    && !seriesRefreshFailedNames.Contains(s.Name)));
        }

        if (filter?.MinOwnedBooks is not null || filter?.MaxOwnedBooks is not null)
        {
            // A catalog-only row (no owned book) has an owned count of zero - only relevant when
            // the caller's minimum is itself zero-or-below, i.e. no effective minimum.
            if (filter.MinOwnedBooks is > 0)
            {
                catalogQuery = catalogQuery.Where(s => false);
            }
        }

        if (catalogFilterActive)
        {
            var eligible = catalogEligibleNames!;
            catalogQuery = catalogQuery.Where(s => eligible.Contains(s.Name));
        }

        if (restrictToNames is not null)
        {
            catalogQuery = catalogQuery.Where(s => restrictToNames.Contains(s.Name));
        }

        var fromCatalog = catalogQuery.Select(s => s.Name);

        // The two value spaces are one: a catalog row's name is exactly the free-text tag value it
        // documents, so a value present on both sides is the same series. UNION (not UNION ALL)
        // therefore removes the overlap, and the value itself is the total-order tiebreaker -
        // unique within the union, so ORDER BY the value alone keeps every page stable.
        var union = fromBooks.Union(fromCatalog);

        if (customSort)
        {
            return await PageSeriesNamesBySortAsync(union, sort!, sortValues, skip, take);
        }

        var total = await union.CountAsync();

        var items = await union
            .OrderBy(value => value)
            .Skip(skip)
            .Take(take)
            .ToListAsync();

        return (items, total);
    }

    /// <summary>
    /// One page of series values in the user's chosen order. The value space is the union of two
    /// tables and the sort keys (owned count, last refresh, the service's missing/completion
    /// figures) live in different tables or outside SQL altogether, so the candidate names are
    /// read once and ordered in memory, ending on the value itself (ordinal, like the SQL BINARY
    /// default) so the order is total and every page stays stable. A series with no value for the
    /// key (never refreshed, no expected books) sorts last in both directions.
    /// </summary>
    private async Task<(List<string> Items, int Total)> PageSeriesNamesBySortAsync(
        IQueryable<string> names, SeriesSort sort, IReadOnlyDictionary<string, double>? sortValues, int skip, int take)
    {
        var candidates = await names.ToListAsync();

        Dictionary<string, double> keys;
        switch (sort.Key)
        {
            case SeriesSortKey.BookCount:
                keys = (await _db.AudiobookSeries.AsNoTracking()
                        .Where(r => r.SeriesName != "")
                        .GroupBy(r => r.SeriesName)
                        .Select(g => new { Series = g.Key, Count = g.Count() })
                        .ToListAsync())
                    .ToDictionary(g => g.Series, g => (double)g.Count, StringComparer.Ordinal);
                // A catalog-only series owns no book, which is a real zero rather than "no value".
                foreach (var name in candidates)
                {
                    keys.TryAdd(name, 0);
                }

                break;
            case SeriesSortKey.LastRefreshed:
                keys = (await _db.Series.AsNoTracking()
                        .Where(s => s.LastRefreshedAt != null)
                        .Select(s => new { s.Name, s.LastRefreshedAt })
                        .ToListAsync())
                    .ToDictionary(s => s.Name, s => (double)s.LastRefreshedAt!.Value.Ticks, StringComparer.Ordinal);
                break;
            case SeriesSortKey.MissingBooks:
            case SeriesSortKey.Completion:
                keys = sortValues is null
                    ? new Dictionary<string, double>(StringComparer.Ordinal)
                    : new Dictionary<string, double>(sortValues, StringComparer.Ordinal);
                break;
            default:
                keys = new Dictionary<string, double>(StringComparer.Ordinal);
                break;
        }

        var withKey = candidates.Where(keys.ContainsKey);
        var ordered = sort.Key == SeriesSortKey.Name
            ? (sort.Descending
                ? candidates.OrderByDescending(n => n, StringComparer.Ordinal)
                : candidates.OrderBy(n => n, StringComparer.Ordinal)).ToList()
            : (sort.Descending
                    ? withKey.OrderByDescending(n => keys[n]).ThenBy(n => n, StringComparer.Ordinal)
                    : withKey.OrderBy(n => keys[n]).ThenBy(n => n, StringComparer.Ordinal))
                .Concat(candidates.Where(n => !keys.ContainsKey(n)).OrderBy(n => n, StringComparer.Ordinal))
                .ToList();

        return (ordered.Skip(skip).Take(take).ToList(), ordered.Count);
    }

    public async Task<(int Total, int Matched)> GetSeriesValueCountsAsync()
    {
        var fromBooks = _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesName != "")
            .Select(r => r.SeriesName)
            .Distinct();
        var fromCatalog = _db.Series.AsNoTracking().Select(s => s.Name);

        var union = fromBooks.Union(fromCatalog);

        var total = await union.CountAsync();
        // Inline matched condition (see GetSeriesValuesPageAsync for why).
        var matched = await _db.Series.AsNoTracking()
            .Where(s => s.MatchedSourceName != null && s.MatchedSourceName != ""
                && s.MatchedSourceId != null && s.MatchedSourceId != "")
            .CountAsync();

        return (total, matched);
    }

    /// <summary>
    /// All audiobooks reduced to the candidate-search fields, projected in SQL rather than loaded
    /// whole. Prefiltered by matching the title's tokens (accent-insensitive LIKE) against
    /// BookName so the service ranking only works against a bounded set, not the entire table.
    /// Bounded to <paramref name="limit"/> rows; final fuzzy ranking is performed in SeriesService.
    /// </summary>
    public async Task<List<SeriesCandidateBook>> GetSeriesCandidateDataAsync(string title, int limit)
    {
        // Patterns wrap each normalized token in %...% so LIKE is substring containment; the
        // escape character keeps a literal '%' or '_' that a token carries from acting as a
        // wildcard. Patterns are precomputed here - the LIKE shape has to reach EF as bound
        // parameters, a string.Format inside the query lambda cannot be translated to SQL.
        var patterns = GetNormalizedTokens(title).Select(t => $"%{t}%").ToList();

        // The matches run against the precomputed BookNameFolded column (kept in sync with
        // BookName by AccentFoldedColumnsInterceptor and backfilled by the
        // AddAccentFoldedSearchColumns migration) rather than wrapping BookName in
        // fold_accents() per row - exactly what SearchAsync/SearchSeriesAsync do, for the same
        // reason: a scalar-function call on the column costs a callback into managed code for
        // every row scanned, on every OR/AND term (#1303). BookNameFolded holds precisely
        // FoldPlain(BookName), the accent fold with no lowercasing, and the token patterns are
        // lowercase, so the swap is behavior-identical: SQLite's default LIKE is
        // case-insensitive over ASCII, which is the same case-folding the old query-time fold
        // relied on.

        // Two-phase prefilter. Phase one: books whose name contains EVERY title token - the
        // exact/near-exact matches the fuzzy ranker would score highest - get the cap's budget
        // first. That order is what stops a generic token ("the") that matches thousands of rows
        // from letting the alphabetical LIMIT starve the genuine match out of the set the ranker
        // ever sees (the rows now sort by coverage, not only by code point). Phase two keeps
        // rows sharing ANY single token - "Hero of Ages" must still surface for "The Hero of
        // Ages" even though it has no "the" - which is exactly the recall the former single-OR
        // query had, just ordered behind every full-coverage row.
        var allMatch = _db.Audiobooks.AsNoTracking();
        foreach (var pattern in patterns)
        {
            allMatch = allMatch.Where(a => EF.Functions.Like(a.BookNameFolded, pattern, LikePatterns.EscapeCharacter));
        }

        var allMatchRows = await QueryCandidateRows(allMatch, limit);
        if (allMatchRows.Count >= limit)
        {
            return allMatchRows;
        }

        // A single token collapses the all-match and broad predicates into the same LIKE, so
        // every matching row already came back above and the broad query - identical predicate
        // minus the ids just returned - is provably empty. Skip it rather than execute a wasted
        // query. The skip must stay keyed on the single-token shape: with two or more tokens
        // the broad (ANY) predicate is a strict superset of the all-match (ALL) one, and CAN
        // surface rows the cap truncated.
        if (patterns.Count == 1)
        {
            return allMatchRows;
        }

        var broad = _db.Audiobooks
            .AsNoTracking()
            .Where(a => patterns.Any(pattern => EF.Functions.Like(a.BookNameFolded, pattern, LikePatterns.EscapeCharacter)));

        var allMatchIds = allMatchRows.Select(r => r.Id).ToList();
        if (allMatchIds.Count > 0)
        {
            broad = broad.Where(a => !allMatchIds.Contains(a.Id));
        }

        var broadRows = await QueryCandidateRows(broad, limit - allMatchRows.Count);
        var merged = new List<SeriesCandidateBook>();
        merged.AddRange(allMatchRows);
        merged.AddRange(broadRows);
        return merged;
    }

    /// <summary>
    /// Applies the candidate projection and the total-order tiebreaker (<c>BookName, then Id</c>)
    /// to a prefiltered <see cref="Audiobook"/> query, capped at <paramref name="take"/> rows.
    /// </summary>
    private async Task<List<SeriesCandidateBook>> QueryCandidateRows(IQueryable<Audiobook> rows, int take)
    {
        var projected = await rows
            .OrderBy(a => a.BookName)
            .ThenBy(a => a.Id)
            .Select(a => new
            {
                a.Id,
                a.BookName,
                Series = a.SeriesRelations!.Where(r => r.IsPrimary).Select(r => r.SeriesName).FirstOrDefault(),
                SeriesPart = a.SeriesRelations!.Where(r => r.IsPrimary).Select(r => r.SeriesPart).FirstOrDefault(),
                a.Year,
                Authors = a.Authors.Select(p => p.Name).ToList(),
            })
            .Take(take)
            .ToListAsync();

        return projected
            .Select(r => new SeriesCandidateBook(r.Id, r.BookName, r.Series, r.SeriesPart, r.Year, r.Authors))
            .ToList();
    }

    /// <summary>
    /// Normalize the input into LIKE-safe tokens using a local subset of NameNormalizer's behavior
    /// (accent fold, lowercase, strip punctuation, split, discard short tokens, deduplicate).
    /// This lives in the Database layer and does not import Services.
    ///
    /// A title carrying a literal '%' or '_' is kept as one whole escaped phrase instead of word
    /// tokens: those characters are LIKE metacharacters, and splitting around them would either
    /// drop them ("The % Book" would then search as "The Book" and match every 'The ? Book' in the
    /// library) or leave a bare wildcard that matches broadly. Kept whole and escaped, the phrase
    /// matches only the literal text.
    /// </summary>
    private static List<string> GetNormalizedTokens(string? title)
    {
        var folded = AccentFolding.FoldPlain(title) ?? string.Empty;
        var lowered = folded.ToLowerInvariant();

        if (lowered.Any(c => c == '%' || c == '_'))
        {
            return new List<string> { LikePatterns.EscapeLikePattern(lowered) };
        }

        // Replace punctuation with spaces so "Dune:" tokenizes to "dune", matching library entries
        // that lack the trailing colon. Mirrors NameNormalizer's punctuation stripping without
        // importing the Services layer.
        var stripped = new string(lowered.Select(c => char.IsLetterOrDigit(c) ? c : ' ').ToArray());

        var tokens = stripped
            .Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(t => t.Length >= 3)
            .Select(LikePatterns.EscapeLikePattern)
            .Distinct(StringComparer.Ordinal)
            .ToList();

        if (tokens.Count == 0)
        {
            tokens.Add(LikePatterns.EscapeLikePattern(folded.ToLowerInvariant()));
        }

        return tokens;
    }

    /// <summary>
    /// Distinct series values only, for the detection of near-duplicate series values.
    /// </summary>
    public async Task<List<string>> GetSeriesNamesAsync()
    {
        // Sorted in memory rather than by SQL - see GetAuthorNamesAsync for why SQLite's BINARY
        // collation is the wrong order for a name list a human reads.
        var series = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesName != "")
            .Select(r => r.SeriesName)
            .Distinct()
            .ToListAsync();

        series.Sort(StringComparer.InvariantCulture);
        return series;
    }

    /// <summary>
    /// The series value whose folded name equals the input's folded name, or null. Folded-column
    /// equality via SQLite LIKE semantics (no wildcards, ESCAPE applied): case-insensitive for
    /// ASCII and accent-insensitive for everything, matching the accent-insensitive search
    /// invariant the "does this value already exist" answer needs.
    /// </summary>
    public async Task<string?> FindSeriesValueByFoldedNameAsync(string value)
    {
        var folded = AccentFolding.FoldPlain(value?.Trim());
        if (string.IsNullOrEmpty(folded))
        {
            return null;
        }

        var pattern = LikePatterns.EscapeLikePattern(folded);
        return await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesNameFolded != null && EF.Functions.Like(r.SeriesNameFolded, pattern, LikePatterns.EscapeCharacter))
            .Select(r => r.SeriesName)
            .FirstOrDefaultAsync();
    }

    /// <summary>
    /// The distinct series values the entry-status classification scores as "similar" candidates,
    /// capped at <paramref name="limit"/> rows. Same bounded, deliberately permissive prefilter
    /// shape as <see cref="PersonRepository.SearchAuthorNamesAsync"/>: full-query containment
    /// ranked ahead of first-token containment, so a common token cannot crowd out the genuine
    /// match from the capped set. Sorted in memory like <see cref="GetSeriesNamesAsync"/> because
    /// a candidate list a human reads must not come back in code-point BINARY order.
    /// </summary>
    public async Task<List<string>> SearchSeriesValuesAsync(string query, int limit)
    {
        var folded = AccentFolding.FoldPlain(query?.Trim());
        if (string.IsNullOrEmpty(folded))
        {
            return new List<string>();
        }

        var firstToken = folded.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? string.Empty;

        // Both patterns are ESCAPEd so a literal '%' or '_' the user typed matches rows containing
        // exactly that character instead of acting as a LIKE wildcard.
        var fullPattern = $"%{LikePatterns.EscapeLikePattern(folded)}%";
        var tokenPattern = $"%{LikePatterns.EscapeLikePattern(firstToken)}%";
        var hasFirstToken = firstToken.Length > 0;

        var series = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesNameFolded != null && (
                EF.Functions.Like(r.SeriesNameFolded, fullPattern, LikePatterns.EscapeCharacter)
                || (hasFirstToken && EF.Functions.Like(r.SeriesNameFolded, tokenPattern, LikePatterns.EscapeCharacter))))
            .OrderByDescending(r => EF.Functions.Like(r.SeriesNameFolded, fullPattern, LikePatterns.EscapeCharacter))
            .ThenBy(r => r.SeriesName)
            .Select(r => r.SeriesName)
            .Distinct()
            .Take(limit)
            .ToListAsync();

        series.Sort(StringComparer.InvariantCulture);
        return series;
    }

    /// <summary>
    /// Books carrying exactly the given series value whose series part is <em>equivalent</em> to
    /// <paramref name="seriesPart"/>, excluding <paramref name="excludeAudiobookId"/>. The
    /// equivalence (numeric with rounding, or trimmed case-insensitive text - see
    /// <see cref="SeriesPartEquivalence"/>) is applied IN SQL via the registered
    /// <c>parts_equivalent</c> scalar function, so the row set is exactly the genuine conflicts,
    /// not an arbitrary slice of the series that is then filtered in memory: a conflict can never
    /// sort past an alphabetical bound and be silently missed. The result is still capped -
    /// <paramref name="limit"/> rows, with an explicit truncation flag when more genuine conflicts
    /// exist, so the caller can tell the user the list is partial rather than claim it is complete.
    ///
    /// Only books carrying the same qualifier set (<paramref name="qualifiers"/>, the serialized
    /// column value) conflict: a dramatized Book 2 and a regular Book 2 are different editions
    /// that legitimately share a series part.
    /// </summary>
    public async Task<(List<SeriesPartConflictRow> Items, bool Truncated)> GetSeriesPartConflictCandidatesAsync(
        string series, long excludeAudiobookId, string seriesPart, string qualifiers, int limit)
    {
        var trimmed = series?.Trim();
        if (string.IsNullOrEmpty(trimmed) || string.IsNullOrWhiteSpace(seriesPart))
        {
            return (new List<SeriesPartConflictRow>(), Truncated: false);
        }

        var rows = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => r.SeriesName == trimmed
                && r.AudiobookId != excludeAudiobookId
                && r.Audiobook.Qualifiers == qualifiers
                && r.SeriesPart != null
                && SeriesPartEquivalence.PartsEquivalent(r.SeriesPart, seriesPart))
            .OrderBy(r => r.Audiobook.BookName).ThenBy(r => r.AudiobookId)
            .Take(limit + 1)
            .Select(r => new SeriesPartConflictRow(r.AudiobookId, r.Audiobook.BookName, r.SeriesPart))
            .ToListAsync();

        var truncated = rows.Count > limit;
        return (truncated ? rows.Take(limit).ToList() : rows, truncated);
    }

    public async Task<Dictionary<string, int>> GetSeriesBookCountsAsync(IReadOnlyCollection<string> seriesValues)
    {
        if (seriesValues.Count == 0)
        {
            return new Dictionary<string, int>();
        }

        var rows = await _db.AudiobookSeries
            .AsNoTracking()
            .Where(r => seriesValues.Contains(r.SeriesName))
            .GroupBy(r => r.SeriesName)
            .Select(g => new { Series = g.Key, Count = g.Count() })
            .ToListAsync();

        return rows.ToDictionary(r => r.Series, r => r.Count, StringComparer.Ordinal);
    }

    public async Task<List<Audiobook>> GetBooksByAuthorNamesAsync(IEnumerable<string> authorNames)
    {
        var names = authorNames.ToList();
        return await _db.Audiobooks
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .Include(a => a.SeriesRelations!.OrderBy(r => r.SortOrder))
            .AsSplitQuery()
            .Where(a => a.Authors.Any(p => names.Contains(p.Name)))
            .ToListAsync();
    }

    public async Task<List<Audiobook>> GetBooksByPersonNamesAsync(IEnumerable<string> personNames)
    {
        var names = personNames.ToList();
        return await _db.Audiobooks
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .Include(a => a.SeriesRelations!.OrderBy(r => r.SortOrder))
            .AsSplitQuery()
            .Where(a => a.Authors.Any(p => names.Contains(p.Name))
                        || a.Narrators.Any(p => names.Contains(p.Name)))
            .ToListAsync();
    }

    public async Task<List<Audiobook>> GetBooksBySeriesValuesAsync(IEnumerable<string> seriesValues)
    {
        var values = seriesValues.ToList();
        return await _db.Audiobooks
            .Include(a => a.Authors)
            .Include(a => a.Narrators)
            .Include(a => a.Genres.OrderBy(g => g.Name))
            .Include(a => a.SeriesRelations!.OrderBy(r => r.SortOrder))
            .AsSplitQuery()
            .Where(a => a.SeriesRelations!.Any(r => values.Contains(r.SeriesName)))
            .ToListAsync();
    }

    public async Task UpdateFilePathAsync(long id, string newFullPath, string newFileName)
    {
        var audiobook = await _db.Audiobooks.FindAsync(id);
        if (audiobook != null)
        {
            audiobook.FileInfoFullPath = newFullPath;
            audiobook.FileInfoFileName = newFileName;
            await _db.SaveChangesAsync();
        }
    }

    /// <summary>
    /// Books with no language recorded, as (id, file path) pairs for the backfill to read the
    /// embedded tag from. Ordered by id so a run is reproducible and its progress monotonic.
    /// </summary>
    public async Task<List<AudiobookLanguageRef>> GetBooksMissingLanguageAsync()
    {
        return await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.Language == null || a.Language == "")
            .OrderBy(a => a.Id)
            .Select(a => new AudiobookLanguageRef(a.Id, a.FileInfoFullPath))
            .ToListAsync();
    }

    public async Task<List<MetadataRefreshEligibleBook>> GetBooksEligibleForMetadataRefreshAsync(DateTime? staleBeforeUtc)
    {
        return await _db.Audiobooks
            .AsNoTracking()
            .Where(a => a.Www != null && a.Www != "" &&
                (staleBeforeUtc == null || a.LastMetadataRefreshedAt == null || a.LastMetadataRefreshedAt < staleBeforeUtc))
            .OrderBy(a => a.LastMetadataRefreshedAt)
            .ThenBy(a => a.Id)
            .Select(a => new MetadataRefreshEligibleBook(a.Id, a.Www, a.LastMetadataRefreshedAt))
            .ToListAsync();
    }

    /// <summary>
    /// Sets just the language column.
    ///
    /// A direct database write is deliberate and safe here, unlike for the fields the binding
    /// invariant in CLAUDE.md covers: Language plays no part in
    /// <c>GenerateRelativeAudiobookPath</c>, so nothing needs relocating, and the only caller
    /// (the backfill) is copying the value *out of* the book's own m4b tag - it cannot desync a
    /// file from its record, because it is reading what the file already says.
    /// </summary>
    public async Task UpdateLanguageAsync(long id, string? language)
    {
        var audiobook = await _db.Audiobooks.FindAsync(id);
        if (audiobook != null)
        {
            audiobook.Language = language;
            await _db.SaveChangesAsync();
        }
    }

    public async Task UpdateCoverFilePathAsync(long id, string? coverFilePath)
    {
        var audiobook = await _db.Audiobooks.FindAsync(id);
        if (audiobook != null)
        {
            audiobook.CoverFilePath = coverFilePath;
            await _db.SaveChangesAsync();
        }
    }

    /// <summary>
    /// Bookkeeping-only column write. A direct write is deliberate and safe, exactly as for
    /// <see cref="UpdateLanguageAsync"/>: the timestamp plays no part in
    /// <c>GenerateRelativeAudiobookPath</c> and is not an m4b tag, so nothing can desync a file
    /// from its record.
    /// </summary>
    public async Task UpdateLastMetadataRefreshedAtAsync(long id, DateTime? whenUtc)
    {
        var audiobook = await _db.Audiobooks.FindAsync(id);
        if (audiobook != null)
        {
            audiobook.LastMetadataRefreshedAt = whenUtc;
            await _db.SaveChangesAsync();
        }
    }

    public async Task DeleteAudiobookAsync(long id)
    {
        var audiobook = await _db.Audiobooks.FindAsync(id);
        if (audiobook != null)
        {
            _db.Audiobooks.Remove(audiobook);
            await _db.SaveChangesAsync();
        }
    }

    public async Task UpdateAudiobookAsync(Audiobook audiobook)
    {
        // Update() only for a detached entity. Callers normally hand back the graph they loaded
        // from GetByIdWithIncludesAsync, which is already tracked and whose changes the change
        // tracker has already worked out - calling Update() on that forces every reachable
        // entity to Modified, so saving one book also emitted a pointless UPDATE for each of its
        // authors, narrators and genres (shared persons/genres rows, rewritten for nothing, once
        // per book in a several-hundred-book alignment run).
        if (_db.Entry(audiobook).State == EntityState.Detached)
        {
            _db.Audiobooks.Update(audiobook);
        }

        await _db.SaveChangesAsync();
    }
}
