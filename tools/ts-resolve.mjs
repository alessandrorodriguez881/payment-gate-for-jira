// Lets Node run the TypeScript sources directly (type stripping) although src/ imports have no
// extension: the Forge bundler (webpack + ts-loader) rejects imports ending in ".ts", and Node's
// ESM loader needs one. So for a relative import that is not found, try the same path + ".ts".
// Used only by the local tests and the bench (`node --import ./tools/ts-resolve.mjs ...`).
import * as nodeModule from 'node:module';

// Node runs .ts files by itself (type stripping) from 22.18 (23.6 on the 23 line), and module.registerHooks
// exists from 22.15. The CI runs Node 24, which is what the README asks for. On a Node that surely cannot run
// them, say so plainly instead of failing on the first .ts file (15-dec).
const [major, minor] = process.versions.node.split('.').map(Number);
const recentEnough = major > 23 || (major === 23 && minor >= 6) || (major === 22 && minor >= 18);
if (!recentEnough || typeof nodeModule.registerHooks !== 'function') {
  console.error(`Payment Gate's tests, bench and offline demo need Node.js 24 or later: they run the TypeScript sources directly. This is Node.js ${process.versions.node}.`);
  process.exit(1);
}

nodeModule.registerHooks({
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
