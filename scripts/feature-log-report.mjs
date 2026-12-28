// Computes the metrics of downloaded feature logs (src/feature-logging) and prints them, or writes them to CSV.
// Run: npm run log-report -- <log.json or folder>... [--metric <name>] [--csv <folder>]
// The TypeScript sources use extensionless imports, which node cannot resolve itself, so they are loaded through vite.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';

const USAGE = `Usage: npm run log-report -- <log.json or folder>... [--metric <name>] [--csv <folder>]
  A folder is read for its .json files.
  --metric  only this metric, for example time-per-feature
  --csv     write each metric to <folder>/<metric>.csv instead of printing it`;

const { values: options, positionals } = parseArgs({
    allowPositionals: true,
    options: { metric: { type: 'string' }, csv: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
});

if (options.help || positionals.length === 0) {
    console.log(USAGE);
    process.exit(positionals.length === 0 && !options.help ? 1 : 0);
}

const jsonFilesIn = (folder) => fs.readdirSync(folder).filter((name) => name.endsWith('.json')).sort().map((name) => path.join(folder, name));
const logFiles = positionals.flatMap((arg) => fs.statSync(arg).isDirectory() ? jsonFilesIn(arg) : [arg]);
const logs = logFiles.map((file) => ({ name: path.basename(file, '.json'), entries: JSON.parse(fs.readFileSync(file, 'utf-8')) }));

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({
    root, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
});

try {
    const { FeatureMetrics } = await vite.ssrLoadModule('/src/feature-logging/featureMetrics.ts');
    const { TableFormat } = await vite.ssrLoadModule('/src/feature-logging/table.ts');

    const allTables = FeatureMetrics.combine(logs);
    const tables = options.metric ? allTables.filter((table) => table.name === options.metric) : allTables;
    if (tables.length === 0) {
        console.error(`Unknown metric '${options.metric}'. Metrics: ${allTables.map((table) => table.name).join(', ')}`);
        process.exitCode = 1;
    }

    for (const table of tables) {
        if (options.csv) {
            fs.mkdirSync(options.csv, { recursive: true });
            const file = path.join(options.csv, `${table.name}.csv`);
            fs.writeFileSync(file, TableFormat.toCsv(table));
            console.log(`Wrote ${file}`);
        } else {
            console.log(`\n${table.title}`);
            if (table.description) {
                console.log(table.description);
            }
            console.table(TableFormat.toRecords(table));
        }
    }
} finally {
    await vite.close();
}
