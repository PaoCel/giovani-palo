// Hook di caricamento solo per i test: sostituisce alcuni import dei file di
// `src/` con moduli finti. Si registra dopo `aliasLoader.mjs`, con
// `data: { mocks: [{ specifier, to, from? }] }`: `from` limita la sostituzione
// ai file che finiscono con uno di quei percorsi.
let mocks = [];

export async function initialize(data) {
  mocks = data.mocks;
}

export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL ?? "";
  if (parent.includes("/src/")) {
    const mock = mocks.find(
      (item) => item.specifier === specifier && (!item.from || item.from.some((end) => parent.endsWith(end))),
    );
    if (mock) return { url: mock.to, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
