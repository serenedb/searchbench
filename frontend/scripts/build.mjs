import { writeFile } from 'node:fs/promises';
import { buildStandalone } from './standalone.mjs';

const html = await buildStandalone();
await writeFile(new URL('../index.html', import.meta.url), html);
console.log(`Wrote frontend/index.html (${Buffer.byteLength(html)} bytes, self-contained)`);
