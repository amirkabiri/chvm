import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const version = /^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){3}$/;
const versionOf = (s, milestone) =>
  typeof s === 'string' && version.test(s) && Number(s.split('.')[0]) === milestone;
const revision = (n) => Number.isSafeInteger(n) && n > 0;

export function verifyLedger(ledger, manifest) {
  if (ledger?.kind !== 'research-only' || !Array.isArray(ledger.rows) ||
    typeof ledger.stableCeiling !== 'string' || !version.test(ledger.stableCeiling)) {
    throw new Error('Invalid research ledger');
  }
  const ceiling = Number(ledger.stableCeiling.split('.')[0]);
  if (!Number.isInteger(ceiling) || ceiling < 144 || ceiling > 250 ||
    ledger.rows.length !== ceiling - 49 || !Array.isArray(manifest) || manifest.length !== 51) {
    throw new Error('Incomplete or unexpected milestone range');
  }
  const native = new Map(manifest.map(row => [row.milestone, row]));
  for (const [i, row] of ledger.rows.entries()) {
    const m = i + 50;
    if (row?.milestone !== m) throw new Error(`Missing or duplicate M${m}`);
    if (m < 92) {
      const crc = typeof row.crc32c === 'string' ? Buffer.from(row.crc32c, 'base64') : null;
      if (row.track !== 'translated-snapshot-candidate' || !revision(row.revision) ||
        typeof row.generation !== 'string' || !/^[1-9][0-9]{9,19}$/.test(row.generation) ||
        !Number.isSafeInteger(row.size) || row.size < 65536 || row.size > 1024 ** 3 ||
        crc?.length !== 4 || crc.toString('base64') !== row.crc32c ||
        (Object.hasOwn(row, 'plistVersion') && !versionOf(row.plistVersion, m))) {
        throw new Error(`Invalid historical pin M${m}`);
      }
    } else if (m === 92) {
      if (row.track !== 'native-snapshot-candidate' || row.revision !== 882387 ||
        row.plistVersion !== '92.0.4506.0') throw new Error('Invalid native M92 pin');
    } else if (m < 144) {
      if (row.track !== 'existing-native-selector' || !revision(row.revision) ||
        !versionOf(row.catalogVersion, m) || row.catalogVersion !== native.get(m)?.version ||
        row.revision !== native.get(m)?.chromium_main_branch_position) {
        throw new Error(`Existing native selector changed for M${m}`);
      }
    } else {
      if (row.track !== 'modern-native-gap' || !revision(row.branchPoint) ||
        !revision(row.fallbackCfT?.revision) || !versionOf(row.fallbackCfT?.version, m) ||
        (m === ceiling && row.fallbackCfT.version !== ledger.stableCeiling)) {
        throw new Error(`Invalid modern candidate M${m}`);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [ledgerPath, manifestPath] = process.argv.slice(2);
  if (!ledgerPath || !manifestPath) throw new Error('Pass the ledger and current Mac ARM manifest.');
  const read = p => JSON.parse(readFileSync(p, 'utf8'));
  verifyLedger(read(ledgerPath), read(manifestPath));
  console.log('Candidate ledger validated; browser readiness was not tested.');
}
