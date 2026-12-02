# data/authored/listings/

One file per provider, `<provider>.yaml`: what providers.dev states of the provider's model list (an authored list,
fields of its models), each statement with a reason and evidence. The README of the repository says how, under
"State what a provider's model list holds". `openai-codex.yaml` holds the Codex login's list until the discovery publishes Codex's own. `devin.yaml` and
`claude-subscription.yaml` state the release dates (`released`) of listed models that have no entry, each from the
lab's own source; the README of the repository says how, under "Release dates". `devin.yaml` also states the name
and per-effort ids (`variants`) Devin's models page gives `swe-2-1-lightning` (SWE-2.1 Ultrafast).
`antigravity.yaml` is Antigravity's list of reasoning models from its own models page (no discovery reads it), with
the plans the page attaches to each model and the CLI ids Antigravity states as `variants`.
`meta-subscription.yaml` is the Muse Code subscription's list from Meta's own model pages (no discovery reads it):
the model IDs Meta offers in Muse Code on every plan, with the reasoning levels Meta's reasoning page states for each.
