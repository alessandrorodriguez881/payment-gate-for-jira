// Lets Node run the TypeScript sources directly (type stripping) although src/ imports have no
// extension: the Forge bundler (webpack + ts-loader) rejects imports ending in ".ts", and Node's
// ESM loader needs one. So for a relative import that is not found, try the same path + ".ts".
// Used only by the local tests and the bench (`node --import ./tools/ts-resolve.mjs ...`).
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      const relative = specifier.startsWith('./') || specifier.startsWith('../');
      if (err?.code === 'ERR_MODULE_NOT_FOUND' && relative && !/\.[cm]?[jt]sx?$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});
