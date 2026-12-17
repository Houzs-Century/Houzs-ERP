-- WHY. Google Maps Platform Service Specific Terms 6.3.1 allow Geocoding API
-- lat/lng to be cached for up to 30 consecutive calendar days, after which it
-- must be deleted. scm.geocode_cache (0197) kept every point forever. This
-- deletes the rows already past 30 days. It runs once: rows that age past 30
-- days later are not read (geocode.ts geocodeCacheCutoff) but stay stored.
--
-- REVERSAL: IRREVERSIBLE (the deleted points are gone). Safe because the table
-- is a cache: geocodeAddressCached fetches and rewrites an address on its next use.

DELETE FROM scm.geocode_cache
WHERE geocoded_at < now() - interval '30 days';
