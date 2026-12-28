// Istanbul coverage for the Workers suite. Each test file loads the whole app, and
// the stock provider sends the full map of it (about 50 MB) back in one message, on
// which the runner stops answering. Here only the counts travel; this process made
// the maps itself and puts them back.
import istanbul from "@vitest/coverage-istanbul";

export default {
  ...istanbul,
  takeCoverage: () =>
    JSON.stringify(
      Object.entries(istanbul.takeCoverage() ?? {}).map(([id, { s, f, b }]) => [id, Object.values(s), Object.values(f), Object.values(b)]),
    ),
  async getProvider() {
    // Loaded by Node itself: run through Vite, the provider's bundled Babel breaks.
    const { createRequire } = await import("node:module");
    const { IstanbulCoverageProvider } = createRequire(import.meta.url)("@vitest/coverage-istanbul/dist/provider.js");
    const provider = new IstanbulCoverageProvider();
    const maps = new Map();
    let mapFor = null;
    const { initialize, onFileTransform, onAfterSuiteRun } = provider;
    provider.initialize = function (ctx) {
      initialize.call(this, ctx);
      this.options.provider = "custom"; // it names itself "istanbul", and the test side would load the stock one
      const instrument = this.instrumenter.instrumentSync;
      this.instrumenter.instrumentSync = function (...args) {
        const code = instrument.apply(this, args);
        // A transform instruments twice; the first result is the code that runs.
        if (mapFor !== null) maps.set(mapFor, this.lastFileCoverage());
        mapFor = null;
        return code;
      };
    };
    provider.onFileTransform = function (code, id, ctx) {
      mapFor = id;
      return onFileTransform.call(this, code, id, ctx);
    };
    provider.onAfterSuiteRun = function (meta) {
      const coverage = {};
      for (const [id, ...counts] of JSON.parse(meta.coverage || "[]")) {
        const map = maps.get(id);
        if (!map) throw new Error(`coverage counts for a file this process did not instrument: ${id}`);
        const [s, f, b] = [map.s, map.f, map.b].map((empty, i) => {
          const keys = Object.keys(empty);
          if (keys.length !== counts[i].length) throw new Error(`coverage counts do not fit the map of ${id}`);
          return Object.fromEntries(keys.map((key, n) => [key, counts[i][n]]));
        });
        coverage[id] = { ...map, s, f, b };
      }
      return onAfterSuiteRun.call(this, { ...meta, coverage });
    };
    return provider;
  },
};
