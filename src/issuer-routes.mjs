// Service-key browser routes the website forwards to the issuer. The Cloudflare ingress
// (issuer-container-worker.mjs) must also let every one of these through.
export const browserServiceRoute = /^\/browser\/(login|callback|logout|session|read|discussion|suggestions|group-join|group-suggest|shelves\/(add|consent)|space-consent(\/callback)?|space-diagnostic(\/(begin|callback))?|club-space\/((write|item|edit|meeting|discussion)\/)?(begin|callback))$/;
