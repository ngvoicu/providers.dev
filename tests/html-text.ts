/** What a page says, as the tests compare it: its words without tags, tooltips or entities. */
export const pageText = (html: string): string =>
  html.replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

/** The section of an entry's page with this heading id. */
export const sectionOf = (html: string, id: string): string => html.split(`<section aria-labelledby="${id}">`)[1]!.split("</section>")[0]!;
