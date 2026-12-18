const test = require('node:test');
const assert = require('node:assert');
const hold = require('./hold');

test('the hold kind and the search-afresh signal reach every listener', () => {
  const kinds = [];
  const searches = [];
  const off = hold.subscribe((k) => kinds.push(k));
  const offSearch = hold.onSearch((why) => searches.push(why));
  hold.set('quiet'); // not a hold
  hold.set('ardas');
  hold.set('ardas'); // no change
  hold.search('hold');
  hold.set('talk');
  hold.set(null);
  off();
  offSearch();
  assert.strictEqual(hold.active(), null);
  assert.deepStrictEqual(kinds, ['ardas', 'talk', null]);
  assert.deepStrictEqual(searches, ['hold']);
});
