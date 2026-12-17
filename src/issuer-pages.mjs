import { readFileSync } from 'node:fs';

// The issuer's own sign-in and consent pages. They load only the issuer's
// self-hosted stylesheet and logo, so the page CSP needs no inline styles or scripts.
export const issuerAssetPath = /^\/issuer-assets\/(issuer\.css|logo\.png)$/;
const assets = {
  'issuer.css': { type: 'text/css; charset=utf-8', body: readFileSync(new URL('./issuer-assets/issuer.css', import.meta.url)) },
  'logo.png': { type: 'image/png', body: readFileSync(new URL('./issuer-assets/logo.png', import.meta.url)) },
};

export function issuerAsset(pathname) {
  const name = issuerAssetPath.exec(pathname)?.[1];
  return name ? assets[name] : undefined;
}

export const escapeHtml = value => String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

function layout(title, body) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>' + escapeHtml(title) + '</title><link rel="stylesheet" href="/issuer-assets/issuer.css"></head>'
    + '<body><header class="issuer-header"><span class="issuer-wordmark"><img src="/issuer-assets/logo.png" width="38" height="38" alt=""> Collective</span></header>'
    + '<main class="issuer-main">' + body + '</main></body></html>';
}

export function loginPage({ error, account = '' } = {}) {
  const describedBy = error ? 'account-error account-hint' : 'account-hint';
  return layout('Sign in · Collective', '<section class="issuer-card" aria-labelledby="title">'
    + '<h1 id="title">Connect your AT Protocol account</h1>'
    + '<p>An app wants to connect to Collective as you. First, tell us which account is yours. You’ll sign in on your own account’s server, so Collective never sees your password.</p>'
    + '<form method="post" class="issuer-form" novalidate>'
    + '<label for="account">Handle or DID</label>'
    + '<input id="account" name="account" required autocomplete="username" autocapitalize="none" spellcheck="false"'
    + ' placeholder="alice.bsky.social" value="' + escapeHtml(account) + '" aria-describedby="' + describedBy + '"'
    + (error ? ' aria-invalid="true" autofocus' : '') + '>'
    + '<p class="issuer-hint" id="account-hint">Your handle, like alice.bsky.social or your own domain, or a DID starting with did:</p>'
    + '<p class="issuer-error" id="account-error" role="alert" aria-live="assertive"' + (error ? '' : ' hidden') + '>' + (error ? escapeHtml(error) : '') + '</p>'
    + '<button class="issuer-primary">Continue</button>'
    + '</form></section>');
}

export function consentPage({ host, local = false, verified, name, permissions, durable = false }) {
  const lines = permissions.map(({ text, granted }) => '<li' + (granted ? ' class="issuer-granted"' : '') + '>' + escapeHtml(text)
    + (granted ? ' <span class="issuer-tag">Already allowed</span>' : '') + '</li>').join('');
  const app = verified
    ? '<p class="issuer-app-name">' + escapeHtml(name) + '</p>'
    : '<p class="issuer-badge">Unverified app</p><p class="issuer-app-name">' + escapeHtml(name) + '</p>'
      + '<p class="issuer-note">This is the name the app gave itself. Collective hasn’t checked who runs it, so judge it by the address below.</p>';
  return layout('Allow access · Collective', '<section class="issuer-card" aria-labelledby="title">'
    + '<h1 id="title">Connect your MCP client</h1>'
    + '<div class="issuer-app">' + app + '</div>'
    + '<div class="issuer-destination"><p>After you allow it, you’ll return to</p>'
    + '<p class="issuer-host">' + escapeHtml(host) + '</p>'
    + (local ? '<p class="issuer-note">An app on this device.</p>' : '')
    + '<p class="issuer-note">Only continue if you started this connection.</p></div>'
    + '<h2>It will be able to</h2><ul class="issuer-permissions">' + lines + '</ul>'
    + (durable ? '<p class="issuer-note">It stays connected until you disconnect it, or until it goes unused for 30 days, and for 90 days at most. It gets no more access than listed here. To disconnect sooner, remove the Collective connection in that app.</p>' : '')
    + '<form method="post" class="issuer-actions">'
    + '<button class="issuer-primary" name="decision" value="allow">Allow</button>'
    + '<button class="issuer-secondary" name="decision" value="deny">Cancel</button>'
    + '</form></section>');
}
