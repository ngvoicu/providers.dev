// The readout of the working-day benchmark's drawing (src/core/workday-page.ts): the message under the pointer, or the
// next one by the arrow keys, with the pause before it and what it cost in each setup. The page is whole without it.
import type { Readout } from "../core/workday-page.ts";

const figure = document.querySelector<HTMLElement>("[data-readout]");
if (figure) {
  const { setups, messages } = JSON.parse(figure.querySelector("script")!.textContent) as Readout;
  const element = <K extends keyof HTMLElementTagNameMap>(name: K, content = ""): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { textContent: content });
  // The numbers as a table for the eye, and in one sentence for a screen reader.
  const box = Object.assign(element("div"), { className: "wt-readout", hidden: true });
  const spoken = Object.assign(element("p"), { className: "sr-only" });
  box.setAttribute("aria-hidden", "true");
  spoken.setAttribute("role", "status");
  figure.append(box, spoken);

  /** Under the message or over it, where the window has the room; else beside it. */
  const place = (area: DOMRect): void => {
    const frame = figure.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = box;
    // On a phone the site's header scrolls away with the page.
    const ceiling = Math.max(0, document.querySelector("header")!.getBoundingClientRect().bottom);
    const under = area.bottom + 8, over = area.top - 8 - height;
    let left = area.left + (area.width - width) / 2, top = under;
    if (under + height > innerHeight) {
      top = over;
      if (over < ceiling) {
        top = (Math.max(area.top, ceiling) + Math.min(area.bottom, innerHeight) - height) / 2;
        left = area.right + 8 + width < frame.right ? area.right + 8 : area.left - 8 - width;
      }
    }
    box.style.left = `${Math.max(8, Math.min(left - frame.left, frame.width - width - 8))}px`;
    box.style.top = `${top - frame.top}px`;
  };

  /** A message's own area, in the one of the two drawings that is shown. */
  const areaOf = (index: number): Element | undefined => [...figure.querySelectorAll(`[data-message="${index}"]`)].find((one) => one.getClientRects().length > 0);
  let current = -1;
  const hide = (): void => {
    figure.querySelector(".wt-on")?.classList.remove("wt-on");
    box.hidden = true;
    current = -1;
  };
  const show = (index: number): void => {
    if (index === current) return;
    hide();
    current = index;
    const { what, costs } = messages[index]!;
    const head = element("thead"), body = element("tbody"), table = element("table");
    head.insertRow().append(...["", "Cost", "Normal", "Extra", "Sent by itself"].map((name) => element("th", name)));
    for (const [i, cost] of costs.entries()) body.insertRow().append(element("th", setups[i]), ...(cost ? cost.map((text) => element("td", text)) : [Object.assign(element("td", "not asked"), { colSpan: 4 })]));
    table.append(head, body);
    box.replaceChildren(element("p", what), table);
    box.hidden = false;
    spoken.textContent = `${what}. ${costs.map((cost, i) => `${setups[i]}: ${cost ? `${cost[0]}, ${cost[2]} extra` : "not asked"}`).join(". ")}.`;
    const area = areaOf(index);
    if (!area) return;
    area.classList.add("wt-on");
    place(area.getBoundingClientRect());
  };
  const point = ({ target }: Event): void => {
    const area = target instanceof Element ? target.closest<SVGElement>("[data-message]") : null;
    if (area) show(Number(area.dataset.message));
    else hide();
  };

  // A finger moves to scroll the page; its tap is a click.
  figure.addEventListener("pointermove", (event) => { if (event.pointerType !== "touch") point(event); });
  figure.addEventListener("pointerleave", (event) => { if (event.pointerType !== "touch") hide(); });
  figure.addEventListener("click", point);
  document.addEventListener("click", ({ target }) => { if (!figure.contains(target as Node)) hide(); });
  figure.addEventListener("blur", hide);
  figure.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(messages.length - 1, current + step));
    areaOf(next)?.scrollIntoView({ block: "nearest" });
    show(next);
  });
  figure.tabIndex = 0;
}
