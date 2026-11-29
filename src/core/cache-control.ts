// How long a browser or any other cache may keep what the Worker answers. Nothing here is a cache of the Worker's
// own: Cloudflare does not cache a Worker's answers on these custom domains, and the Worker keeps none.

/**
 * Everything made from the publication (pages, their markdown, the API, the sitemaps, llms.txt): five minutes, then
 * served while it is checked again for up to an hour. A new import is seen as soon as that check answers.
 */
export const PUBLICATION_CACHE = "public, max-age=300, stale-while-revalidate=3600";

/** A file whose name carries a hash of its content: it never changes under that name. */
export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";

