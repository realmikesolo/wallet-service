import fs from 'node:fs';
import type { BuildOptions, Plugin } from 'esbuild';

export function buildOptions({ plugins }: { plugins: Plugin[] }) {
  return {
    outdir: 'dist' as const,
    entryPoints: ['src/index.ts'] as const,
    plugins,

    platform: 'node' as const,
    format: 'esm' as const,
    target: 'es2024' as const,
    bundle: true,

    outExtension: { '.js': '.mjs' as const },
    mainFields: ['module', 'main'] as const,
    banner: {
      js: [
        "import { createRequire } from 'node:module';",
        "import __nodeUrl from 'node:url';",
        "import __nodePath from 'node:path';",
        'const require = createRequire(import.meta.url);',
        'const __filename = __nodeUrl.fileURLToPath(import.meta.url);',
        'const __dirname = __nodePath.dirname(__filename);',
      ].join('\n'),
    },
  } satisfies BuildOptions;
}

export function cleanupPlugin(): Plugin {
  return {
    name: 'cleanup',
    setup(build): void {
      build.onStart(() => {
        const { outdir } = build.initialOptions;

        if (!outdir) {
          throw new Error('Missing outdir option');
        }

        if (fs.existsSync(outdir)) {
          fs.rmSync(outdir, { recursive: true });
        }
      });
    },
  };
}
