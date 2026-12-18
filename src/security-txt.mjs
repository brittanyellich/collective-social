export function securityTxt(request, url) {
  if (url.pathname !== '/.well-known/security.txt' && url.pathname !== '/security.txt') return;
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const policy = `Contact: https://github.com/brittanyellich/collective-social/security/advisories/new
Expires: 2027-12-18T00:00:00.000Z
Preferred-Languages: en
Canonical: ${url.origin}/.well-known/security.txt
`;
  return new Response(request.method === 'HEAD' ? null : policy, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
  });
}
