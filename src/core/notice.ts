// /data/NOTICE.txt: the dataset's notice of where its parts come from. It names the publication (its version and time),
// so `npm run data` writes it into the Worker's own bundle (publication.txt), never as a file of the site: a data file
// carries nothing that changes when the data does not.
import type { Meta } from "./schema.ts";

export function noticeText(meta: Meta): string {
  const piSnapshot = meta.pi.snapshot;
  return [
    "providers.dev dataset",
    `Dataset version ${meta.dataset_version}, generated ${meta.generated_at}.`,
    "",
    "The baseline of this dataset is imported from models.dev (https://models.dev,",
    "https://github.com/anomalyco/models.dev), MIT License, Copyright (c) 2025 models.dev.",
    `Imported ${meta.upstream.fetched_at}${meta.upstream.commit ? ` at commit ${meta.upstream.commit}` : ""}. The full license is in LICENSE-models.dev.txt.`,
    "",
    "Everything under a `providers_dev` key except `providers_dev.pi`, every entry whose `providers_dev.origin` is \"added\"",
    "(its `providers_dev.pi` excepted), and every field listed in a `providers_dev.provenance` array is by providers.dev",
    "and is not part of models.dev.",
    "providers.dev is not affiliated with or endorsed by models.dev.",
    "",
    "The Pi block of an entry (providers_dev.pi) is imported from the model catalog of Pi",
    "(https://pi.dev/api/models, https://github.com/earendil-works/pi), MIT License, Copyright (c) 2025 Mario Zechner.",
    piSnapshot
      ? `Imported ${piSnapshot.fetched_at}${piSnapshot.revision ? ` at catalog revision ${piSnapshot.revision}` : ""}. The full license is in LICENSE-pi.txt.`
      : "This dataset holds no Pi data. The full license is in LICENSE-pi.txt.",
    "providers.dev is not affiliated with or endorsed by Pi.",
    "",
  ].join("\n");
}
