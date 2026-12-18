// /data/NOTICE.txt: the dataset's notice of where its parts come from. It names the publication (its version and time),
// so it is written by the Worker from /api/v1/meta, never stored as a file: a data file carries nothing that changes
// when the data does not.
import type { Meta } from "./schema.ts";

export function noticeText(meta: Meta): string {
  return [
    "providers.dev dataset",
    `Dataset version ${meta.dataset_version}, generated ${meta.generated_at}.`,
    "",
    "The baseline of this dataset is imported from models.dev (https://models.dev,",
    "https://github.com/anomalyco/models.dev), MIT License, Copyright (c) 2025 models.dev.",
    `Imported ${meta.upstream.fetched_at}${meta.upstream.commit ? ` at commit ${meta.upstream.commit}` : ""}. The full license is in LICENSE-models.dev.txt.`,
    "",
    "Everything under a `providers_dev` key, every entry whose `providers_dev.origin` is \"added\", and every field",
    "listed in a `providers_dev.provenance` array is by providers.dev and is not part of models.dev.",
    "providers.dev is not affiliated with or endorsed by models.dev.",
    "",
    "Nothing in this dataset is imported from the model catalog of Pi (https://pi.dev/api/models). The Pi routes",
    "(directory.pi_routes of /api/v3/meta) are written by providers.dev. Pi (https://github.com/earendil-works/pi)",
    "is MIT License, Copyright (c) 2025 Mario Zechner; its license is in LICENSE-pi.txt.",
    "providers.dev is not affiliated with or endorsed by Pi.",
    "",
  ].join("\n");
}
