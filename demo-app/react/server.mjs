import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startDemo } from '../src/server.mjs';

const routes = new Set(['/', '/shop', '/orders', '/estimate', '/availability', '/delivery', '/delivery-summary']);
const assetTypes = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };

export async function startReactDemo({ dev = false, port = 5175, ...options } = {}) {
  const index = new URL(dev ? './index.html' : './dist/index.html', import.meta.url);
  const template = await readFile(index, 'utf8');
  const vite = dev ? await (await import('vite')).createServer({
    root: fileURLToPath(new URL('.', import.meta.url)),
    configFile: false,
    publicDir: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false },
  }) : null;

  const notFound = (response) => response.writeHead(404).end();
  const frontend = {
    routes,
    async render(path, bootstrap) {
      const data = JSON.stringify(bootstrap).replaceAll('<', '\\u003c');
      const html = template.replace('<!--demo-bootstrap-->', () =>
        `<link rel="stylesheet" href="/shop.css"><script id="demo-bootstrap" type="application/json">${data}</script>`);
      return vite ? vite.transformIndexHtml(path, html) : html;
    },
    async serveAsset(request, response, path) {
      if (vite) {
        return new Promise((resolve, reject) => {
          response.once('finish', resolve);
          response.once('close', resolve);
          vite.middlewares(request, response, (error) => {
            if (error) reject(error);
            else notFound(response);
          });
        });
      }
      const extension = /^\/assets\/[\w-]+\.(js|css)$/.exec(path)?.[1];
      if (!extension) return notFound(response);
      try {
        const body = await readFile(new URL(`./dist${path}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': assetTypes[extension] }).end(body);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        notFound(response);
      }
    },
  };

  try {
    const demo = await startDemo({ ...options, port, frontend });
    return { ...demo, close: async () => {
      try {
        await vite?.close();
      } finally {
        await demo.close();
      }
    } };
  } catch (error) {
    await vite?.close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { FIXED, PORT, OUTOFORDER_TOKEN, DEMO_RESET, SEARCH_DELAY } = process.env;
  const demo = await startReactDemo({
    dev: process.argv.includes('--dev'),
    port: PORT === undefined ? 5175 : Number(PORT),
    fixed: FIXED === '1',
    token: OUTOFORDER_TOKEN,
    enableReset: DEMO_RESET === '1',
    searchDelay: SEARCH_DELAY,
  });
  console.log(`Paper & Grain React listening at ${demo.origin} (${FIXED === '1' ? 'fixed' : 'buggy'})`);
}
