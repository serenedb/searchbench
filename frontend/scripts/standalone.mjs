import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const frontend = new URL('../', import.meta.url);
const resultsPath = fileURLToPath(new URL('results.json', frontend));

/**
 * The standalone page as one self-contained HTML string.
 *
 * @param {object} [options]
 * @param {string} [options.results] the rows to embed, as JSON text; results.json when omitted
 * @param {import('vite').InlineConfig} [options.vite] merged into the build's configuration
 */
export async function buildStandalone({ results, vite = {} } = {}) {
  const rows = results ?? (await readFile(resultsPath, 'utf8'));
  const result = await build({
    ...vite,
    configFile: fileURLToPath(new URL('vite.config.ts', frontend)),
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    plugins: [
      {
        name: 'searchbench-results',
        enforce: 'pre',
        load: (id) => (id === resultsPath ? rows : null),
      },
      ...(vite.plugins ?? []),
    ],
    build: { ...vite.build, write: false },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output);
  const script = outputs.filter((o) => o.type === 'chunk').map((o) => o.code).join('\n');
  const styles = outputs.filter((o) => o.type === 'asset' && o.fileName.endsWith('.css'));
  const unexpected = outputs.filter((o) => o.type === 'asset' && !o.fileName.endsWith('.css'));
  if (unexpected.length) throw new Error(`Unbundled assets: ${unexpected.map((o) => o.fileName)}`);

  // Library mode embeds fonts/images as data URLs. Classic inline JS also works
  // over file://, where module scripts and fetch('./results.json') are restricted.
  const css = styles.map((o) => o.source.toString()).join('\n');
  const template = await readFile(new URL('dev.html', frontend), 'utf8');
  const resultsHash = createHash('sha256').update(rows).digest('hex');
  return template
    .replace('</head>', () =>
      `<meta name="searchbench-results-sha256" content="${resultsHash}">\n` +
      `<style>${css.replace(/<\/style/gi, '<\\/style')}</style>\n  </head>`)
    .replace(/<script type="module"[^>]*><\/script>/, () =>
      `<script>${script.replace(/<\/script/gi, '<\\/script')}</script>`);
}
