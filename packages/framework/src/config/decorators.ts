/**
 * Compiles page files the way Lit and FAST need: TypeScript's legacy
 * decorators, and class fields that are assigned, not defined. It is what
 * `experimentalDecorators: true` with `useDefineForClassFields: false` does.
 *
 * Nitro's bundler does not read these from the app's tsconfig.json.
 */
import type { NitroConfig } from 'nitro/types';

const transform = {
  decorator: { legacy: true },
  assumptions: { setPublicClassFields: true },
  typescript: { removeClassFieldsWithoutInitializer: true },
};

export const legacyDecorators: Pick<NitroConfig, 'rolldownConfig' | 'oxc'> = {
  rolldownConfig: { transform },
  // The same for an app that sets `builder: 'rollup'`.
  oxc: { transform },
};
