// The price an entry's page prints is the price /api/v3/readings/<provider> gives the tools that read providers.dev,
// rate by rate (RRC-01, RRC-02). Not only its source and its date (scripts/lib/page-api-parity.ts): every rate of every
// condition. Three checks, each over every entry:
//
// 1. The tables. The reading's `price` (each row of each rate table in its order, with its condition and its value;
//    the billing table; the reference and its rates; the stamp; the conditions; plus build-time withheld meters) is
//    what the page's own entry compiles to (`pageTables`, src/core/v3/entries.ts + projection.ts). A rate changed, a
//    row moved, dropped or added, a withheld meter, a billing or a reference that is not the entry's: each is a
//    difference, named by its row.
// 2. The values. The page's own rules (`pricing.rules`, the rules its Price section prints), read in their listed order
//    as the page reads them (a set replaces the rate of its charge in its unit, a multiply scales it), give at a request
//    the price the API's tables give at the same request (src/core/v3/select.ts). The requests: the base one (standard
//    tier, not batch, global region, an empty context, no cache lifetime asked, at the publication time) and the
//    request of every row of every rate table of the reading and of every rule of the page (batch or not, each service
//    tier, each region, a context just above each threshold, each cache write lifetime, each dated change). The
//    charges: text input, output, cache read, every cache write lifetime, and every other charge in its own unit.
//    A withheld meter, a request a login cannot make, and an introductory charge the page does not state are
//    counted separately, by whether the API returns a number or null. Cache writes and lifetimes are also
//    checked through the client evaluator with the API, option and hint that select each regime.
// 3. The page. The figures the entry page prints (its price tile and answer, its table of rates, each conditional
//    rate, the next change, the winning price in Provenance and the price clients receive in Used by)
//    are read back out of HTML and Markdown. Reference prices use the API list tables.
//    When the API withholds a rate, the display is checked against the authored tariff.
//
// Pure: it reads what it is given. Run by tests/page-api-parity.test.ts and by `npm run compare:readings`.
export { emptyPriceParity, type PriceDifference, type PricePage, type PriceParity } from "./price-parity/report.ts";
export type { ReadingPricing } from "./price-parity/rates.ts";
export { pageTables, pricingDifferences } from "./price-parity/tables.ts";
export { baseRequest, type PriceRequest } from "./price-parity/requests.ts";
export { cacheDifferences, priceValueDifferences } from "./price-parity/values.ts";
export { renderedPriceDifferences } from "./price-parity/rendered.ts";
export { billingDifference } from "./price-parity/billing.ts";
