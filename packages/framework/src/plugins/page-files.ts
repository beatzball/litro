/**
 * Which files are pages. Used by the page scanner, and by the client build to
 * tell a page from any other module.
 */

import fastGlob from 'fast-glob';
import { resolve } from 'pathe';

/**
 * Scans `pages/` under the given root directory and returns all page files
 * as absolute paths, sorted lexicographically.
 */
export async function scanPageFiles(rootDir: string): Promise<string[]> {
  const pagesDir = resolve(rootDir, 'pages');

  const files = await fastGlob('**/*.{ts,tsx}', {
    cwd: pagesDir,
    absolute: true,
    followSymbolicLinks: true,
    onlyFiles: true,
    ignore: [
      '**/*.d.ts',     // TypeScript declaration files — never page routes
      '**/*.test.ts',  // Test files
      '**/*.spec.ts',  // Spec files
      '**/-*.ts',      // Dash-prefixed files are disabled routes
      '**/-*.tsx',
    ],
  });

  return files.sort();
}
