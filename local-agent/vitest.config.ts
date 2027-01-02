import {configDefaults, defineConfig} from 'vitest/config';
// Desktop and AGY IPC suites use node:test; run npm run test:native.
export default defineConfig({test:{exclude:[...configDefaults.exclude,'desktop/tests/**','connected/agy-rewrite.test.mjs','release/work-controls.test.mjs']}});
