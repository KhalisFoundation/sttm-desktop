const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { build, OUT } = require('./sound-guide-panel');

test('copies the guide sections exactly as written', () => {
  const guide =
    '<p>x</p><section class="pad">\n  <div class="eyebrow">Which one are you?</div><a href="https://a">A</a>\n</section>' +
    '<section class="pad">\n  <p class="tip"><b>First test:</b> tip</p>\n</section><section>other</section>';
  const out = build(guide);
  assert.ok(out.includes('<div class="eyebrow">Which one are you?</div><a href="https://a">A</a>'));
  assert.ok(out.includes('<p class="tip"><b>First test:</b> tip</p>'));
  assert.ok(!out.includes('other'));
});

test('fails loudly when the guide has changed shape', () => {
  assert.throws(() => build('<section>nothing here</section>'), /not found/);
});

test('the shipped part has the three setups, their drawings and only https links', () => {
  const part = fs.readFileSync(OUT, 'utf8');
  assert.strictEqual((part.match(/class="path( best)?"/g) || []).length, 3);
  assert.strictEqual((part.match(/<svg/g) || []).length, 3);
  const links = part.match(/href="[^"]*"/g) || [];
  assert.ok(links.length >= 7);
  links.forEach((l) => assert.match(l, /^href="https:\/\//));
  assert.ok(!/<script/i.test(part));
});
