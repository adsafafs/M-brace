/**
 * Module-resolution hook: js/arcane-arena.mjs imports the vendored Owlbear SDK
 * as "./vendor/obr-sdk.mjs". When a test registers this loader first, that
 * import resolves to tests/fake-obr.mjs instead, so the module runs against an
 * in-memory scene. Nothing else in the resolution chain is affected.
 */
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith("vendor/obr-sdk.mjs")) {
    return { url: new URL("./fake-obr.mjs", import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
