'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('inline application JavaScript parses after integration', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const inlineScripts = [...html.matchAll(/<script(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>/gi)]
    .map(match => match[1])
    .filter(source => source.trim());
  assert.ok(inlineScripts.length > 0, 'expected the main inline application script');
  for (const source of inlineScripts) new vm.Script(source, { filename: 'index.html:inline-script' });
});

test('application loads the shared storage modules before its main script', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const atomic = html.indexOf('src/core/atomic-indexeddb.js');
  const migration = html.indexOf('src/core/stock-ledger-migration.js');
  const purchase = html.indexOf('src/core/purchase-commit-v21.js');
  const inline = html.indexOf('<script>');
  assert.ok(atomic >= 0 && migration > atomic && purchase > migration && inline > purchase);
});
