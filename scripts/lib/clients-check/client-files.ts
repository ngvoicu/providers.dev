// Where a client's checkout keeps a module.
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * The path of a module in a checkout. pi-cache-keeper keeps its modules in src/ on main; its releases up to 0.18.0 have
 * them at the root, under the same names. A module that is in neither place is named where main has it.
 */
export function clientFile(dir: string, file: string): string {
  const path = join(dir, file);
  const atRoot = join(dir, file.replace(/^src\//, ""));
  return !existsSync(path) && existsSync(atRoot) ? atRoot : path;
}
