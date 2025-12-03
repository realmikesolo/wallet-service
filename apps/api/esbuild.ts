import { buildOptions, cleanupPlugin } from 'build';
import esbuild from 'esbuild';

const options = buildOptions({
  plugins: [cleanupPlugin()],
});
esbuild.build(options);
