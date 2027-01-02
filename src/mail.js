// Email goes through Brevo's free API. Set both secrets to turn it on:
//   npx wrangler secret put BREVO_API_KEY
//   npx wrangler secret put MAIL_FROM        (an address you verified in Brevo)
export async function sendMail(env, { to, subject, body, headers, type, name }) {
  if (!env.BREVO_API_KEY || !env.MAIL_FROM) {
    console.log('Email not sent: BREVO_API_KEY and MAIL_FROM are not set.');
    return false;
  }
  const address = (text) => {
    const match = text.match(/^\s*"?(.*?)"?\s*<([^>]+)>\s*$/);
    return match ? { email: match[2].trim(), ...(match[1] && { name: match[1] }) } : { email: text.trim() };
  };
  const list = (value) => [value].flat().flatMap((item) => String(item).split(',')).filter((item) => item.trim()).map(address);

  const mail = { sender: { email: env.MAIL_FROM, name: name || undefined }, to: list(to), subject };
  let contentType = type;
  for (const line of [headers].flat().join('\n').split(/\r?\n/)) {
    const [, key, value] = line.match(/^([\w-]+):\s*(.*)$/) || [];
    if (!key) continue;
    const header = key.toLowerCase();
    if (header === 'content-type') contentType = value;
    if (header === 'reply-to' && value) mail.replyTo = list(value)[0];
    if ((header === 'cc' || header === 'bcc') && value) mail[header] = list(value);
  }
  mail[contentType.includes('html') ? 'htmlContent' : 'textContent'] = body || ' ';

  let response;
  try {
    response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify(mail),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    console.log(`Email failed: ${e.message}`);
    return false;
  }
  if (!response.ok) console.log(`Email failed: ${response.status} ${(await response.text()).slice(0, 200)}`);
  return response.ok;
}
