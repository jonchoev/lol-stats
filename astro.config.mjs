import { defineConfig } from 'astro/config';

// Static output: every page is plain HTML built once per deploy.
// No ads, no trackers, almost no JavaScript.
export default defineConfig({
  output: 'static',
});
