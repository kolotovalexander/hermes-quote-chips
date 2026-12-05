const MAP = {
  '@hermes/plugin-sdk': './stubs/sdk.mjs',
  react: './stubs/react.mjs',
  'react/jsx-runtime': './stubs/jsx-runtime.mjs'
}

export function resolve(specifier, context, next) {
  if (MAP[specifier]) {
    return { url: new URL(MAP[specifier], import.meta.url).href, shortCircuit: true }
  }

  return next(specifier, context)
}
