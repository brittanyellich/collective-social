import { issuerGrantSchema } from './issuer-grants.mjs';
import { issuerStateSchema } from './issuer-storage.mjs';

export async function openIssuerD1({ account, database, token }, fetcher = fetch) {
  if (!/^[a-f0-9]{32}$/i.test(account ?? '')
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(database ?? '')
    || !token) throw new TypeError('Expected Cloudflare account, D1 database and API token');
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`;
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  async function query(sql, values) {
    const response = await fetcher(endpoint, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ sql, params: values.map(String) }),
    });
    if (!response.ok) throw new Error(`Issuer D1 request failed (${response.status})`);
    const payload = await response.json();
    if (!payload.success || !payload.result?.length || payload.result.some(result => !result.success)) {
      throw new Error('Issuer D1 query failed');
    }
    return payload.result[0];
  }
  await query(issuerStateSchema + ';' + issuerGrantSchema, []);
  return {
    prepare(sql) {
      return {
        async get(...values) { return (await query(sql, values)).results?.[0]; },
        async run(...values) { return { changes: (await query(sql, values)).meta?.changes }; },
      };
    },
    close() {},
  };
}
