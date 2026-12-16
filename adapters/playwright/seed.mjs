// Run once on a fresh disposable Mealie 3.31.0 container.
import { request } from '@playwright/test';
import assert from 'node:assert/strict';

const api = await request.newContext({ baseURL: 'http://127.0.0.1:19931', maxRedirects: 0 });
try {
  assert.equal((await (await api.get('/api/app/about')).json()).version, 'v3.31.0');
  const login = await api.post('/api/auth/token', {
    form: { username: 'changeme@example.com', password: 'MyPassword' },
    failOnStatusCode: true,
  });
  const headers = { Authorization: 'Bearer ' + (await login.json()).access_token };
  for (const name of ['Apple Tart', 'Banana Bread']) {
    const response = await api.post('/api/recipes', { headers, data: { name }, failOnStatusCode: true });
    console.log(name, response.status());
  }
} finally {
  await api.dispose();
}
