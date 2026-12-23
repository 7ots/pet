import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mailHtml } from './mail-html.mjs';

test('mail html: logo, escaped text and only the given url as a link', () => {
  const h = mailHtml('Hi <b>\n\nhttps://7ots.com/auth/email?token=a\n\nhttps://evil.test/', { url: 'https://7ots.com/auth/email?token=a', label: 'Sign in' });
  assert.match(h, /<img src="https:\/\/7ots\.com\/brand\/apple-touch-icon\.png" width="40" height="40" alt=""/);
  assert.match(h, /Hi &lt;b&gt;/);
  assert.match(h, />Sign in<\/a>/);
  assert.equal(h.match(/<a /g).length, 2);
  assert.doesNotMatch(h, /href="https:\/\/evil/);
  assert.doesNotMatch(mailHtml('see https://evil.test/'), /<a /);
});
