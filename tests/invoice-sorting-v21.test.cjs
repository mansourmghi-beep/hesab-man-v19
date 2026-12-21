'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('invoice date sorting handles timestamps, numeric strings, and ISO dates', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const match = html.match(/function invoiceSortDateValue\(value\) \{[\s\S]*?\n    \}/);
  assert.ok(match, 'invoiceSortDateValue helper must exist');
  const context = {};
  vm.runInNewContext(match[0] + ';this.sortDate=invoiceSortDateValue;', context);
  const oldDate = Date.UTC(2026, 0, 1);
  const newDate = Date.UTC(2026, 0, 2);
  assert.equal(context.sortDate(oldDate), oldDate);
  assert.equal(context.sortDate(String(oldDate)), oldDate);
  assert.equal(context.sortDate('2026-01-02T00:00:00.000Z'), newDate);
  assert.equal(context.sortDate(null), 0);
});

test('all four invoice lists use the shared date-aware sorting comparator', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /arr\.sort\(\(a,b\)=>\{if\(sort==='high'\)/);
  assert.match(html, /invoiceSortDateValue\(a\.date\)-invoiceSortDateValue\(b\.date\)/);
  for (const kind of ['sale', 'purchase', 'saleReturn', 'purchaseReturn']) {
    assert.ok(html.includes('id="invoiceSort-' + kind + '"'));
  }
});
