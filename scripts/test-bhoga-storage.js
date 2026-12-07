// Self-check for the Bhoga Storage Locations writers in GoogleAppsScript.code.optimized.js.
// Runs the real Apps Script code against an in-memory sheet. Usage: node scripts/test-bhoga-storage.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function fakeSheet(rows) {
  return {
    rows,
    getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }),
    appendRow: row => rows.push(row.slice()),
    deleteRow: n => rows.splice(n - 1, 1),
    getLastRow: () => rows.length,
    getRange: (row, col, numRows = 1, numCols = 1) => ({
      setValue: v => { rows[row - 1][col - 1] = v; },
      setValues: vals => vals[0].slice(0, numCols).forEach((v, i) => { rows[row - 1][col - 1 + i] = v; }),
    }),
  };
}

const storage = fakeSheet([['Ingredient', 'Room', 'Sublocation', 'InitialStock', 'CurrentStock', 'Unit']]);
const deliveries = fakeSheet([
  ['Timestamp', 'Ingredient', 'Category', 'ExpectedQty', 'DeliveredQty', 'Unit', 'Status', 'UserID'],
  ['2026-01-01', 'Rice', 'Grains', 10, 10, 'kg', 'delivered', 'user-1'],
]);
const sheets = { 'Storage Locations': storage, Deliveries: deliveries };

const ctx = {
  console,
  SpreadsheetApp: {
    getActiveSpreadsheet: () => null,
    openById: () => ({ getSheetByName: name => sheets[name] || null }),
  },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
  CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
  ContentService: {
    MimeType: { JSON: 'json' },
    createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }),
  },
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'GoogleAppsScript.code.optimized.js'), 'utf8'), ctx);

const update = data => {
  const res = ctx.bhogaUpdateStorageLocation(data);
  assert.strictEqual(res.status, 'success', res.message);
  return res;
};
const read = () => ctx.bhogaGetStorageLocations().data;

// Bug 1: values land in the right columns and read back correctly.
update({ ingredientName: 'Rice', room: 'Pantry', sublocation: 'Shelf A', stock: 20, unit: 'kg' });
assert.deepStrictEqual(read(), [
  { ingredientName: 'Rice', room: 'Pantry', sublocation: 'Shelf A', initialStock: 20, currentStock: 20, unit: 'kg' },
]);

// Bug 2: updating the same location changes the row instead of appending another.
update({ ingredientName: 'Rice', room: 'Pantry', sublocation: 'Shelf A', stock: 25, unit: 'kg' });
assert.strictEqual(read().length, 1);
assert.strictEqual(read()[0].currentStock, 25);

// Bug 4: deltas apply to the stored value, so two deliveries both count; never below 0.
update({ ingredientName: 'Rice', room: 'Pantry', sublocation: 'Shelf A', delta: -5, unit: 'kg' });
update({ ingredientName: 'Rice', room: 'Pantry', sublocation: 'Shelf A', delta: -5, unit: 'kg' });
assert.strictEqual(read()[0].currentStock, 15);
assert.strictEqual(read()[0].initialStock, 25, 'deltas must not touch InitialStock');
update({ ingredientName: 'Rice', room: 'Pantry', sublocation: 'Shelf A', delta: -100, unit: 'kg' });
assert.strictEqual(read()[0].currentStock, 0);

// Bug 3: put-away adds to existing stock instead of replacing it.
update({ ingredientName: 'Rice', room: 'Pantry', sublocation: 'Shelf A', stock: 15, unit: 'kg' });
assert.strictEqual(ctx.bhogaMoveToStorage({ ingredient: 'Rice', room: 'Pantry', sublocation: 'Shelf A', quantity: 10, unit: 'kg' }).status, 'success');
assert.strictEqual(read()[0].currentStock, 25);
assert.strictEqual(read().length, 1);
// ...and marks the delivery stored without clobbering UserID.
assert.deepStrictEqual(deliveries.rows[1].slice(6), ['stored', 'user-1']);

// Admin edit that moves a location updates the old row instead of duplicating it.
update({ ingredientName: 'Rice', room: 'Cold Room', sublocation: '', stock: 25, unit: 'kg', matchRoom: 'Pantry', matchSublocation: 'Shelf A' });
assert.deepStrictEqual(read().map(l => `${l.room}|${l.sublocation}|${l.currentStock}`), ['Cold Room||25']);

// Delete removes the row.
update({ ingredientName: 'Rice', room: 'Cold Room', sublocation: '', remove: true });
assert.deepStrictEqual(read(), []);

console.log('bhoga storage checks passed');
