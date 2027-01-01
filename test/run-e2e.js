const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'padboard-'));
console.log('캡처 저장:', out);
const r = spawnSync(require('electron'), [path.join(__dirname, '..')], { stdio: 'inherit', timeout: 90000, env: { ...process.env, PADBOARD_E2E: out } });
process.exit(r.status ?? 1);
