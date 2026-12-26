export const a = 1;
export function load() {
  const s = "import(1)";
  return import("./ok.js");
}
