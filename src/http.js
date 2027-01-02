// PHP has no network, so WordPress's HTTP requests are made here.
const MAX_DOWNLOAD = 8 * 1024 * 1024; // a bigger zip will not fit once unpacked

export async function outgoing(php, ownHost, { url, method, body, headers, filename }) {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol)) return { error: 'Only web addresses can be requested.' };
  // A request to this site would wait on itself.
  if (target.host === ownHost) return { error: 'EdgePress cannot send a request to itself.' };
  try {
    const isForm = body && typeof body === 'object';
    const response = await fetch(target, {
      method,
      signal: AbortSignal.timeout(20000),
      headers: { 'user-agent': headers?.['user-agent'] || 'WordPress', ...(isForm && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: method === 'GET' || method === 'HEAD' ? undefined : isForm ? formEncode(body).toString() : body || undefined,
    });
    const reply = { code: response.status, headers: Object.fromEntries(response.headers), body: '' };
    if (filename) {
      const tooLarge = { error: 'This is too large for EdgePress: the download is over 8 MB.' };
      if (Number(response.headers.get('content-length')) > MAX_DOWNLOAD) {
        await response.body?.cancel();
        return tooLarge;
      }
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.byteLength > MAX_DOWNLOAD) return tooLarge;
      php.writeFile(filename, data);
    }
    else reply.body = await response.text();
    return reply;
  } catch (e) {
    return { error: e.message };
  }
}

// WordPress passes nested arrays, which PHP expects as name[key]=value.
function formEncode(data, prefix, out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(data)) {
    const name = prefix ? `${prefix}[${key}]` : key;
    if (value && typeof value === 'object') formEncode(value, name, out);
    else out.append(name, value);
  }
  return out;
}
