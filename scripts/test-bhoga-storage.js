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

// Admin edit (no stock sent) moves the row and keeps live stock: Current stays 10 (not reset to Initial 15).
update({ ingredientName: 'Rice', room: 'Pantry', sublocation: 'Shelf A', delta: -15, unit: 'kg' });
update({ ingredientName: 'Rice', room: 'Cold Room', sublocation: '', unit: 'kg', matchIngredient: 'Rice', matchRoom: 'Pantry', matchSublocation: 'Shelf A' });
assert.deepStrictEqual(read().map(l => `${l.room}|${l.sublocation}|${l.initialStock}|${l.currentStock}`), ['Cold Room||15|10']);

// Renaming the ingredient updates the same row instead of adding a second one.
update({ ingredientName: 'Basmati Rice', room: 'Cold Room', sublocation: '', unit: 'kg', matchIngredient: 'Rice', matchRoom: 'Cold Room', matchSublocation: '' });
assert.deepStrictEqual(read().map(l => `${l.ingredientName}|${l.currentStock}`), ['Basmati Rice|10']);

// Moving onto a location that already exists is refused (no duplicate key).
update({ ingredientName: 'Basmati Rice', room: 'Pantry', sublocation: '', stock: 3, unit: 'kg' });
const clash = ctx.bhogaUpdateStorageLocation({ ingredientName: 'Basmati Rice', room: 'Pantry', sublocation: '', unit: 'kg', matchRoom: 'Cold Room', matchSublocation: '' });
assert.strictEqual(clash.status, 'error');
assert.strictEqual(read().length, 2);

// Delete removes the location.
update({ ingredientName: 'Basmati Rice', room: 'Pantry', sublocation: '', remove: true });
update({ ingredientName: 'Basmati Rice', room: 'Cold Room', sublocation: '', remove: true });
assert.deepStrictEqual(read(), []);

// Rows left by the old code: 5 values in 6 columns (stock in InitialStock, unit in CurrentStock),
// and one appended row per change.
storage.rows.push(['Dal', 'Pantry', '', 8, 'kg']);
storage.rows.push(['Ghee', 'Pantry', '', 9, 'kg'], ['Ghee', 'Pantry', '', 4, 'kg']);
assert.deepStrictEqual(read().map(l => `${l.ingredientName}|${l.currentStock}|${l.unit}`), ['Dal|8|kg', 'Ghee|4|kg']);

// A change starts from the real stock and rewrites the row in the right shape.
update({ ingredientName: 'Dal', room: 'Pantry', sublocation: '', delta: -3 });
assert.deepStrictEqual(storage.rows.find(r => r[0] === 'Dal'), ['Dal', 'Pantry', '', 8, 5, 'kg']);

// Updating a duplicated key keeps the current (bottom) row and drops the stale ones.
update({ ingredientName: 'Ghee', room: 'Pantry', sublocation: '', delta: 1 });
assert.deepStrictEqual(storage.rows.filter(r => r[0] === 'Ghee'), [['Ghee', 'Pantry', '', 4, 5, 'kg']]);

// Put-away marks the delivery the app picked (by timestamp), not the first one with that name.
deliveries.rows.push(
  ['2026-02-01T10:00:00.000Z', 'Dal', 'Grains', 5, 5, 'kg', 'delivered', 'user-2'],
  [new Date('2026-02-02T10:00:00.000Z'), 'Dal', 'Grains', 2, 2, 'kg', 'delivered', 'user-3'] // Sheets may store a Date
);
const move = extra => ctx.bhogaMoveToStorage(Object.assign({ ingredient: 'Dal', room: 'Pantry', sublocation: '', unit: 'kg' }, extra));
assert.strictEqual(move({ quantity: 2, timestamp: '2026-02-02T10:00:00.000Z' }).status, 'success');
assert.deepStrictEqual(deliveries.rows.slice(-2).map(r => r[6]), ['delivered', 'stored']);
assert.strictEqual(read().find(l => l.ingredientName === 'Dal').currentStock, 7);

// Retrying a move that already went through is refused and adds nothing.
assert.strictEqual(move({ quantity: 2, timestamp: '2026-02-02T10:00:00.000Z' }).status, 'error');
assert.strictEqual(read().find(l => l.ingredientName === 'Dal').currentStock, 7);

// Bad numbers are rejected without touching the sheet.
assert.strictEqual(move({ quantity: null, timestamp: '2026-02-01T10:00:00.000Z' }).status, 'error');
assert.strictEqual(move({ quantity: 'abc', timestamp: '2026-02-01T10:00:00.000Z' }).status, 'error');
assert.strictEqual(ctx.bhogaUpdateStorageLocation({ ingredientName: 'Dal', room: 'Pantry', sublocation: '', delta: 'abc' }).status, 'error');
assert.strictEqual(read().find(l => l.ingredientName === 'Dal').currentStock, 7);
assert.strictEqual(deliveries.rows[deliveries.rows.length - 2][6], 'delivered');

// Delete removes every row of the key, so no stale duplicate resurfaces.
storage.rows.push(['Ghee', 'Pantry', '', 7, 'kg']);
update({ ingredientName: 'Ghee', room: 'Pantry', sublocation: '', remove: true });
assert.deepStrictEqual(read().map(l => l.ingredientName), ['Dal']);

console.log('bhoga storage checks passed');
