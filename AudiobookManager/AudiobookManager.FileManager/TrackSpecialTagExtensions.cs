using System.Text.RegularExpressions;
using ATL;

namespace AudiobookManager.FileManager;

public static class TrackSpecialTagExtensions
{
    private static readonly Regex _mp4SeriesPartRegex = new Regex(@"^\d+$");

    public const string mp4Name = "MPEG-4 Part 14";

    private static readonly Dictionary<SpecialTagField, string> _emptyMap = new Dictionary<SpecialTagField, string>();

    // ATL strips the "----:mean:" prefix when reading back a freeform atom whose mean is the
    // default "com.apple.iTunes" namespace, exposing it in AdditionalFields under the bare field
    // name only (see ATL's MP4 reader). Since all these fields use that default namespace, the
    // keys here must be the bare names too, or writes round-trip to a key ReadSpecialTag never
    // finds (the value still lands in the same underlying atom on disk either way).
    private static readonly Dictionary<SpecialTagField, string> _mp4Map = new Dictionary<SpecialTagField, string>()
    {
        { SpecialTagField.ASIN, "ASIN" },
        { SpecialTagField.Rating, "RATING WMP" },
        { SpecialTagField.Subtitle, "SUBTITLE" },
        { SpecialTagField.Www, "WWWAUDIOFILE" },
        { SpecialTagField.ItunesGapless, "pgap" },
        { SpecialTagField.ItunesMediaType, "stik" },
        { SpecialTagField.ShowMovement, "shwm" },
        { SpecialTagField.Mp4Series, "SERIES" },
        { SpecialTagField.Mp4SeriesPart, "SERIES-PART" }
    };

    // ATL 7.22 appends the codec to the format name ("MPEG-4 Part 14 / AAC-LC"), where earlier
    // versions reported just "MPEG-4 Part 14". An exact match silently stopped recognizing every
    // m4b (series, subtitle, ASIN... all fell into the non-MP4 branch), so match the prefix.
    private static bool IsMp4(Track track)
    {
        return track.AudioFormat.Name.StartsWith(mp4Name, StringComparison.Ordinal);
    }

    public static string? ReadSpecialTag(this Track track, SpecialTagField field)
    {
        var map = GetSpecialTagFieldMap(track);
        var fieldExists = map.TryGetValue(field, out var key);
        if (!fieldExists || key is null)
        {
            return null;
        }

        return ExtractFromAdditionalFields(track, key);
    }

    public static void WriteSpecialTag(this Track track, SpecialTagField field, string? value)
    {
        var map = GetSpecialTagFieldMap(track);
        var fieldExists = map.TryGetValue(field, out var key);
        if (!fieldExists || key is null)
        {
            return;
        }

        // A previous save (or another tool) may have written this field code with different
        // casing. AdditionalFields matches field codes case-insensitively when saving, but keeps
        // whichever casing was already present, so remove any stale-cased entry first to avoid
        // the casing drifting away from our canonical key forever.
        var existingKey = track.AdditionalFields.Keys.FirstOrDefault(
            k => !k.Equals(key, StringComparison.Ordinal) && k.Equals(key, StringComparison.OrdinalIgnoreCase));
        if (existingKey is not null)
        {
            track.AdditionalFields.Remove(existingKey);
        }

        if (value is null)
        {
            track.AdditionalFields.Remove(key);
        }
        else
        {
            track.AdditionalFields[key] = value;
        }
    }

    public static void WriteSeriesPart(this Track track, string? seriesPart)
    {
        track.WriteSpecialTag(SpecialTagField.Mp4SeriesPart, seriesPart);

        // Assigning null to a raw Track string property is a silent no-op in ATL, so a part that is
        // cleared (or non-numeric, which Movement Part cannot hold) has to be written as "" or the
        // previous Movement Part survives and GetSeriesPart falls back to it.
        if (IsMp4(track))
        {
            var regexMatch = _mp4SeriesPartRegex.Match(seriesPart ?? "");
            // Actually stored in Movement Part
            track.SeriesPart = regexMatch.Success ? regexMatch.Value : "";
        }
        else
        {
            track.SeriesPart = seriesPart ?? "";
        }
    }

    public static string? GetSeries(this Track track)
    {
        if (IsMp4(track))
        {
            // Prefer the custom iTunes SERIES tag, but fall back to the standard
            // SeriesTitle field (©mvn) for files tagged by external tools like Audiobookshelf
            return track.ReadSpecialTag(SpecialTagField.Mp4Series)
                ?? GetNullStringIfEmpty(track.SeriesTitle);
        }

        return track.SeriesTitle;
    }

    public static string? GetSeriesPart(this Track track)
    {
        if (IsMp4(track))
        {
            // Prefer the custom iTunes SERIES-PART tag, but fall back to the standard
            // Movement Part field (©mvi) for files tagged by external tools like Audiobookshelf
            return track.ReadSpecialTag(SpecialTagField.Mp4SeriesPart)
                ?? GetNullStringIfEmpty(track.SeriesPart);
        }

        return track.SeriesPart;
    }

    private static string? ExtractFromAdditionalFields(Track track, string key)
    {
        return track.AdditionalFields.TryGetValue(key, out var value) ? GetNullStringIfEmpty(value) : null;
    }

    private static string? GetNullStringIfEmpty(string? str)
    {
        return str is null || string.IsNullOrWhiteSpace(str) ? null : str;
    }

    private static Dictionary<SpecialTagField, string> GetSpecialTagFieldMap(Track track)
    {
        return IsMp4(track) ? _mp4Map : _emptyMap;
    }
}
