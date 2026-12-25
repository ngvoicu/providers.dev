import { expect, it } from "vitest";
import { get } from "./v3-published.ts";

it("gives each of Google AI Ultra's five models Pi's two limits: Google's page for the plan states none", () => {
  for (const model of ["gemini-helium", "gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"]) {
    const { limits } = get(`google-ai-ultra/${model}`);
    expect([limits?.input_window?.source, limits?.max_output?.source], model).toEqual(["pi.dev", "pi.dev"]);
  }
});
