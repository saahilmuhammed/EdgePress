import assert from 'node:assert';
import { test } from 'node:test';
import { sendMail } from '../src/mail.js';

test('WordPress mail becomes a Brevo request', async () => {
  let sent;
  globalThis.fetch = async (url, options) => ((sent = JSON.parse(options.body)), new Response('{}'));
  const ok = await sendMail(
    { BREVO_API_KEY: 'k', MAIL_FROM: 'shop@example.com' },
    { to: 'Asha <a@example.com>, b@example.com', subject: 'Order', body: '<p>Hi</p>', headers: 'Content-Type: text/html\r\nReply-to: Owner <o@example.com>\r\n', type: 'text/plain', name: 'My Shop' },
  );
  assert.ok(ok);
  assert.deepStrictEqual(sent.to, [{ email: 'a@example.com', name: 'Asha' }, { email: 'b@example.com' }]);
  assert.strictEqual(sent.htmlContent, '<p>Hi</p>');
  assert.strictEqual(sent.replyTo.email, 'o@example.com');
});
