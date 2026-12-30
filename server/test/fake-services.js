import { registerHooks } from 'node:module';

// Import this first, then load the code under test with await import()
const fakes = { 'services/youtube.js': './fake-youtube.js', 'localModels.js': './fake-models.js' };

registerHooks({
  resolve(specifier, context, next) {
    const match = Object.keys(fakes).find((name) => specifier.endsWith(name));
    return match ? { url: new URL(fakes[match], import.meta.url).href, shortCircuit: true } : next(specifier, context);
  },
});
