// Upstream ships MolangJS as untyped MIT source; the adapter is checked against this boundary.
declare module "*/molang-lib/molang.js" {
  const Molang: any;
  export default Molang;
}
