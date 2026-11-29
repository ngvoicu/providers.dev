// The modules Wrangler makes of the generated files of worker/generated/ (worker/bundle.ts): a `.txt` file is its
// text, a `.bin` file its bytes.
declare module "*.txt" {
  const text: string;
  export default text;
}
declare module "*.bin" {
  const bytes: ArrayBuffer;
  export default bytes;
}
