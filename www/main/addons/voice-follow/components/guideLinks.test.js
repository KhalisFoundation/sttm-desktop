// Unit tests for guideLinks.js — run with: node --test www/main/addons/voice-follow/components/
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { guidePath, GUIDE_FILE, WHATSAPP_URL, SLACK_URL } = require('./guideLinks');

describe('Voice Autopilot help links', () => {
  it('finds the guide from the compiled panel folder', () => {
    const from = path.join('/x', 'www', 'js', 'addons', 'voice-follow', 'components');
    assert.equal(guidePath(from), path.join('/x', 'www', 'assets', 'docs', GUIDE_FILE));
  });

  it('opens the unpacked copy in an installed app', () => {
    const from = path.join(
      '/Apps/STTM.app/Contents/Resources/app.asar',
      'www/js/addons/voice-follow/components',
    );
    assert.equal(
      guidePath(from),
      path.join('/Apps/STTM.app/Contents/Resources/app.asar.unpacked/www/assets/docs', GUIDE_FILE),
    );
  });

  it('ships the guide and unpacks it', () => {
    const root = path.join(__dirname, '..', '..', '..', '..', '..');
    assert.ok(fs.existsSync(path.join(root, 'www', 'assets', 'docs', GUIDE_FILE)));
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.ok(pkg.build.asarUnpack.includes('www/assets/docs/**/*'));
  });

  it('links to a WhatsApp group invite', () => {
    assert.match(WHATSAPP_URL, /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+$/);
  });

  it('links to a Slack invite', () => {
    assert.match(SLACK_URL, /^https:\/\/join\.slack\.com\/[A-Za-z0-9/~_-]+$/);
  });
});
