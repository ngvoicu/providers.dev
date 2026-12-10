// The provider's own documentation as a source (docs/design/provider-docs-source.md): a hand-kept, dated file per set
// of pages (data/authored/provider-docs/<set>.yaml), what a person read off the provider's pages in their own rows,
// each value with its page and the day it was read. It is the source `provider-docs`, between providers.dev and
// models.dev in the one order of the safe values. Here: the file's schema, and the one function that turns a record's
// price into models.dev's `cost` shape (`docsCost`), so that a price is read in one form only. Pure: no file, no
// network, no clock.

export { QUOTED, type Quoted, type DocsRecord, ProviderDocsFile, parseDocsYaml } from "./provider-docs/file.ts";
export { millionths, docsCost, docsEntry } from "./provider-docs/cost.ts";
export { PAGE_STATUSES, type PageStatus, PAGE_OUTCOMES, type PageOutcome, CHECK_QUANTITIES, type CheckQuantity, DocsDifference, DocsUnreadable, ProviderDocsPageCheck, ProviderDocsValueCheck, ProviderDocsSetCheck, ProviderDocsCheckFile, DOCS_CONFIRM_INTERVAL_DAYS, pureSha256, authoredPageSha256, pageText } from "./provider-docs/check-file.ts";
export { activePageCheck, docsDates, docsEffort, type WithdrawnQuantity, applyDocsCheck } from "./provider-docs/apply-check.ts";
export { daysBetween, mergeDocsCheckFile, type ProviderDocsMeta, docsMeta } from "./provider-docs/merge-check.ts";
