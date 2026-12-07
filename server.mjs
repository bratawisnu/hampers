import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { db, hosted } from './database.mjs';
import { createApp, initializeDatabase } from './app.mjs';

const password = process.env.OWNER_PASSWORD;
if (!password) throw new Error('Isi OWNER_PASSWORD sebelum menjalankan aplikasi.');
await initializeDatabase(db);

const handler = createApp({
  db,
  username: process.env.OWNER_USERNAME || 'hampers',
  password,
  hosted,
  vercelRouting: hosted,
  secureCookies: process.env.COOKIE_SECURE === '1',
  clientAddressHeader: hosted ? 'x-vercel-forwarded-for' : undefined,
  stylesheet: readFileSync(new URL('./public/style.css', import.meta.url)),
  script: readFileSync(new URL('./public/checkout.js', import.meta.url))
});

export default handler;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const bind = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  const server = createServer(handler);
  server.listen(port, bind, () => console.log(`Pesan Hampers tersedia di http://${bind}:${server.address().port}`));
}
