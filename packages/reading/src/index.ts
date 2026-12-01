// providers-dev-reading: the rules R1 to R8 of providers.dev's "Reading the data as a client"
// (https://providers.dev/docs/api/#reading), as code. The site, its consistency check and the clients import it; none
// keeps a copy. The worked examples (examples.json) are its test suite.

export * from "./read.ts";

/** The version of providers.dev's API (/api/v1) whose answers and rules this version of the package reads. */
export const API = "1.22.0";
