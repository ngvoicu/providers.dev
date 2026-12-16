// The picker of an article (src/components/articles/Picker.astro): the reader picks one of a few values, and every
// text of the article that follows it (`data-picked`, written by Picked.astro) shows its text for that value. The
// page is written for the value picked at first; the picker shows only once this script runs.
const picker = document.querySelector<HTMLFieldSetElement>("[data-picker]");
if (picker) {
  const article = picker.closest("article") ?? document;
  const show = (value: string): void => {
    for (const element of article.querySelectorAll<HTMLElement>("[data-picked]")) {
      const text = (JSON.parse(element.dataset.picked ?? "{}") as Record<string, string>)[value];
      if (text !== undefined) element.textContent = text;
    }
  };
  picker.addEventListener("change", (event) => {
    if (event.target instanceof HTMLInputElement) show(event.target.value);
  });
  // A browser that restores a page may restore another choice than the one it was written for.
  const restored = picker.querySelector<HTMLInputElement>("input:checked");
  if (restored) show(restored.value);
  picker.hidden = false;
}

// A module, as the shell imports it: it exports nothing.
export {};
