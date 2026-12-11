import { SITE } from "../crawl.ts";
import { V2_PATHS } from "./routes.ts";

export function apiGuide(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>API v2 guide | providers.dev</title>
<meta name="description" content="Read the providers.dev model catalog, request prices and cache settings through API v2.">
<link rel="canonical" href="${SITE}${V2_PATHS.docs}">
<link rel="icon" href="/favicon.svg">
<style>
:root { color-scheme: light dark; font: 1rem/1.6 system-ui, sans-serif; }
body { margin: 0; }
header, main { max-width: 48rem; margin-inline: auto; padding: 1rem 1.5rem; }
header { border-bottom: 1px solid GrayText; }
h1, h2 { line-height: 1.25; }
code { overflow-wrap: anywhere; }
</style>
</head>
<body>
<header><a href="/">providers.dev</a></header>
<main>
<h1>API v2 guide</h1>
<p>Browse model entries, then read the limits, prices, and cache settings for a specific provider and request.</p>
<p><a href="${V2_PATHS.openapi}">OpenAPI 3.1 schema</a> · <a href="${V2_PATHS.examples}">Worked examples</a> · <a href="/docs/api/">Full API reference</a></p>
<h2>Browse the catalog</h2>
<ul>
<li><a href="${V2_PATHS.meta}"><code>${V2_PATHS.meta}</code></a> gives the publication and the directory of reading files, including providers with only a listing.</li>
<li><a href="${V2_PATHS.providers}"><code>${V2_PATHS.providers}</code></a> lists catalog providers. <code>${V2_PATHS.provider}</code> gives a provider and all of its slim entry summaries.</li>
<li><a href="${V2_PATHS.entries}?provider=openai&amp;limit=3"><code>${V2_PATHS.entries}?provider=openai&amp;limit=3</code></a> filters the entry list. Use <code>?disagree=true</code> or <code>?disagree=false</code> to filter by source conflicts. <code>sort=changed</code> orders by the newest source-record date; use <code>order=desc</code> for newest first. The OpenAPI schema lists all filters and sort keys.</li>
<li><code>${V2_PATHS.entry}</code> gives one entry. Encode the provider and model identifiers separately. A model identifier can contain slashes.</li>
</ul>
<p>Lists default to 50 rows and allow up to 200. Follow <code>next_offset</code> until it is <code>null</code>. The <code>total</code> counts all matches before paging.</p>
<p>Entry detail includes current limits, prices, and controls. Add <code>?expand=evidence</code> for citations and source history or <code>?expand=evaluations</code> for run results, cache selections and cache proofs. To get both, use <code>?expand=evidence,evaluations</code>. Each requested field is present, even when its arrays are empty.</p>
<h2>Source dates</h2>
<p>Every entry and summary has <code>changed</code> with fixed <code>models.dev</code>, <code>providers.dev</code> and <code>pi.dev</code> keys. Each non-null value is the UTC day that source's record for this entry last changed; a null means that source has no record for the entry.</p>
<p><code>verified</code> remains the newest providers.dev evidence, correction or evaluation date, and always equals <code>changed["providers.dev"]</code>. <code>sort=verified</code> orders by that providers.dev date; <code>sort=changed</code> considers the newest non-null value across all three source dates.</p>
<h2>Read a provider in one request</h2>
<p><a href="${V2_PATHS.readings.replace("{provider}", "openai")}"><code>${V2_PATHS.readings}</code></a> gives one provider's complete client contract. Rows with <code>entry: false</code> describe listing-only models. Check the listing and offer positions when reproducing a vendor's own listing order.</p>
<p>Evaluate the published decision tables against the request's actual facts. Read rows in order and use the first applicable value. If an unknown fact can change the winning value, treat the result as unknown. Use explicit request settings before eligible defaults. Price each observed cache-write bucket at the rate for that retention.</p>
<p><code>billing</code> describes how usage is charged. <code>reference</code> describes an API-equivalent valuation for comparison. Read both fields for subscriptions. The list price preview applies to standard synchronous text at base context. A conditional request can use different rates.</p>
<p><code>null</code> means unknown. Zero is a stated value. An empty array is a known empty set. Cache profiles distinguish the documented retention, the lifetime to rely on and independent comparison results. A measured <code>rely_on_s</code> is pooled over the evaluations that count, and <code>hit_rate_inside</code> is the share of their checks up to it that hit: 0.95 or more is every or nearly every check, below is best effort. <code>through</code> names a lower lifetime only for a client a side-by-side measurement proved lower, and <code>checks</code> marks with <code>counts</code> the evaluations the value is pooled from. Input and output limits are separate bounds.</p>
<h2>Keep a consistent snapshot</h2>
<p>Compare <code>contract_version</code>, <code>dataset_version</code> and <code>generated_at</code> from metadata with every reading and expansion used together. On a mismatch, refresh metadata and retry the whole set. The worked examples are pinned to their own snapshot for offline conformance tests.</p>
<p>Store <code>ETag</code> with the response and send it as <code>If-None-Match</code> to revalidate. A matching validator returns 304. HEAD returns the headers for the corresponding GET. Different expansion sets have different validators.</p>
<p>A 400 means the request parameters are invalid. A 404 means the resource is unknown. A 405 lists the allowed methods. A 503 means the publication is temporarily unavailable and includes <code>Retry-After</code>.</p>
<p>API v1 (<code>/api/v1/</code> and <code>/api.json</code>) was retired on 2026-12-07 and returns <code>410 Gone</code>. Use <code>/api/v2/</code>.</p>
</main>
</body>
</html>`;
}
