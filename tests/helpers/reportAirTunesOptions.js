// Preloaded into a server child process (NODE_OPTIONS=--require) to print the
// options the server gives the AirPlay library. The library itself is unchanged.
const Module = require('module');

const realLoad = Module._load;
Module._load = function load(request, ...rest) {
  const loaded = realLoad.call(this, request, ...rest);
  if (request !== 'airtunes2') return loaded;
  return new Proxy(loaded, {
    construct(target, constructorArguments, newTarget) {
      console.log(`AirTunes options: ${JSON.stringify(constructorArguments)}`);
      return Reflect.construct(target, constructorArguments, newTarget);
    }
  });
};
