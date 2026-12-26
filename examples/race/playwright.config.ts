import { defineConfig } from '@playwright/test';

export default defineConfig({
  timeout: 20_000,
  projects: [
    { name: 'mealie-3.31.0', testMatch: 'mealie.spec.ts', use: { baseURL: 'http://127.0.0.1:19931' } },
    { name: 'mealie-3.33.0', testMatch: 'mealie.spec.ts', use: { baseURL: 'http://127.0.0.1:19933' } },
    { name: 'homebox', testMatch: 'homebox.spec.ts', use: { baseURL: 'http://127.0.0.1:19941' } },
    { name: 'vikunja', testMatch: 'vikunja.spec.ts', use: { baseURL: 'http://127.0.0.1:19942' } },
    { name: 'gitea', testMatch: 'gitea.spec.ts', use: { baseURL: 'http://127.0.0.1:19943' } },
  ],
});
