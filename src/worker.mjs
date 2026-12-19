import { securityTxt } from './security-txt.mjs';
import { meetupCalendar } from './meetup-calendar.mjs';
import { bookCover } from './book-cover.mjs';
import { bookQuery, searchBooks } from './bookhive-search.mjs';
import { avatar } from './avatar.mjs';
import { handleTypeahead } from './handle-typeahead.mjs';
import { feedDeadline, homeReading, memberReading, readingShelf, timer, viewerProfile, within } from './follow-reading.mjs';
import { formLocation, meetingInput } from './club-meeting.mjs';

// Every zone the runtime knows, so the browser's own zone can be preselected.
const timeZones = Intl.supportedValuesOf?.('timeZone') ?? ['America/Los_Angeles', 'America/New_York', 'Europe/London', 'UTC'];
import { z } from 'zod';
import { member } from './demo.mjs';
import { demoService, liveService } from './service.mjs';
import { key, mcp, mcpResource, post, review, stars } from './mcp.mjs';
import { agentFacts, forAgentsBlock, llmsTxt, unauthorizedBody } from './agent-docs.mjs';
import { listKey, listName, listPolicy, listSearch, listSource, retryId } from './group-list.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';
import { bookPickerView, bookView, shelfConsentView, connectView, locationFields, groupsView, groupView, groupHubView, groupListsView, groupListSettingsView, h, suggestionsView, home, layout, profileView, shelvesView, signInView, spaceConsentView, spaceNotice, threadView, welcome } from './view.mjs';

export { DemoState } from './state.mjs';

const cookieName = 'collective_demo';
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'referrer-policy': 'same-origin' };

// Signed-in pages load the account menu script, so only they get script-src.
function html(title, body, viewer, active, status = 200, options) {
  const policy = headers['content-security-policy'] + (viewer ? "; script-src 'self'" : '');
  return new Response(layout(title, body, viewer, active, options), { status,
    headers: { ...headers, 'content-security-policy': policy, 'content-type': 'text/html; charset=utf-8' } });
}
const text = (value, status) => new Response(value, { status, headers });
const redirect = (location, cookie) => new Response(null, {
  status: 303, headers: { ...headers, location, ...(cookie && { 'set-cookie': cookie }) },
});
const cookie = (value, lifetime) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${lifetime}`;

async function form(request, schema, decode = fields => Object.fromEntries(fields)) {
  const type = request.headers.get('content-type');
  if (!type?.startsWith('application/x-www-form-urlencoded')) throw new RequestError(415, 'Expected a form');
  const reader = request.body.getReader();
  let size = 0;
  const decoder = new TextDecoder();
  let payload = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 64_000) {
      await reader.cancel();
      throw new RequestError(413, 'Form is too large');
    }
    payload += decoder.decode(value, { stream: true });
  }
  const result = schema.strict().safeParse(decode(new URLSearchParams(payload + decoder.decode())));
  if (!result.success) throw new RequestError(400, 'Check the form and try again');
  return result.data;
}

function contributionPolicy({ kind, who }) {
  const entries = who.split(',').map(value => value.trim()).filter(Boolean);
  const policy = listPolicy.safeParse(kind === 'selectedRoles' ? { kind, roles: entries }
    : kind === 'specificPeople' ? { kind, people: entries } : { kind });
  if (!policy.success) throw new RequestError(400, 'Choose at least one valid role or person');
  return policy.data;
}

const demoEnabled = (url, env) => env.COLLECTIVE_DEMO === 'true'
  && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
function demoActor(request, channel) {
  if (channel === 'mcp') return member(/^Bearer collective-demo-([a-z]+)$/.exec(request.headers.get('authorization') ?? '')?.[1]);
  return member(/(?:^|;\s*)collective_demo=([a-z]+)(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1]);
}
// Server-Timing for signed-in pages: the issuer round trip plus the issuer's own
// upstream breakdown (category names and durations only).
const pageTimings = new WeakMap();
const timingNames = new Set(['grain', 'svcauth', 'pds', 'plc', 'oauth', 'introspect', 'store', 'other', 'read']);
// Only known category names with whole-number durations and call counts pass through.
function allowedTimings(header) {
  return (header ?? '').split(',').map(entry => entry.trim()).filter(entry => {
    const match = /^([a-z]+);dur=\d{1,7}(?:;desc="\d{1,4} calls?")?$/.exec(entry);
    return match && timingNames.has(match[1]);
  }).slice(0, timingNames.size);
}

function browserGateway(env, url) {
  const issuer = env.GROUPS_ORIGIN && URL.parse(env.GROUPS_ORIGIN);
  if (env.BROWSER_ORIGIN !== url.origin || !env.GROUPS_SERVICE_KEY
    || issuer?.protocol !== 'https:' || issuer.origin !== env.GROUPS_ORIGIN) return;
  return async (request, pathname, body) => {
    const target = new URL(pathname, issuer);
    const forwarded = new Headers({ 'x-collective-service-key': env.GROUPS_SERVICE_KEY });
    for (const header of ['cookie', 'origin', 'content-type']) {
      const value = request.headers.get(header);
      if (value) forwarded.set(header, value);
    }
    const started = performance.now();
    const response = await fetch(target, { method: request.method, headers: forwarded, body, redirect: 'manual' });
    const timings = pageTimings.get(request);
    if (timings) {
      timings.push(`issuer;dur=${Math.round(performance.now() - started)}`);
      timings.push(...allowedTimings(response.headers.get('server-timing')));
    }
    return response;
  };
}

const shelfStatus = z.enum(['reading', 'wantToRead', 'finished', 'abandoned']);
const shelfForm = z.object({ hiveId: z.string().regex(/^bk_[A-Za-z0-9_-]{1,128}$/), status: shelfStatus });

// Only the reader's query goes to the catalog; the page shows at most twelve matches.
async function bookSearch(url) {
  const raw = (url.searchParams.get('q') ?? '').slice(0, 100);
  const query = bookQuery(raw);
  if (!query) return { query: raw.trim() && raw, results: [] };
  try {
    return { query, results: await searchBooks(query) };
  } catch {
    return { query, results: [], failed: true };
  }
}
const shelfNotices = {
  created: '<p role="status">Book added to your shelf.</p>', moved: '<p role="status">Book moved to the new shelf.</p>',
  unchanged: '<p role="status">That book is already on that shelf.</p>',
  preview: '<p role="status">Preview mode: books are not saved.</p>',
  unavailable: '<p role="alert">That book is no longer in the BookHive catalog.</p>',
  failed: '<p role="alert">The book could not be saved. Try again in a moment.</p>',
  cancelled: '<p role="status">No changes made. Your shelves are just as you left them.</p>',
  declined: '<p role="status">Shelf access wasn’t approved, so nothing was added. You can still browse and suggest books.</p>',
  'other-account': '<p role="alert">That approval came from a different account, so nothing was added. Sign in to the same account and try again.</p>',
};
const shelfNotice = url => shelfNotices[url.searchParams.get('book')] ?? '';
const pickerPage = async (url, viewer, render) => render('Add a book', bookPickerView({ ...await bookSearch(url),
  status: url.searchParams.get('status') ?? undefined }), viewer, '/shelves');

async function handler(request, env) {
  const url = new URL(request.url);
  const policy = url.origin === 'https://collectivesocial.app' && securityTxt(request, url);
  if (policy) return policy;
  const demo = demoEnabled(url, env);
  const account = { signOut: demo ? '/sign-out' : '/browser/logout', mcpUrl: url.origin + '/mcp', demo };
  const render = (title, body, viewer, active, status, options) => html(title, body, viewer, active, status, { account, ...options });
  const resource = demo ? undefined : mcpResource(env);
  const canonicalResource = resource && url.origin === resource.origin;
  const agents = canonicalResource ? agentFacts(resource, env.MCP_ISSUER) : undefined;
  if (url.pathname === '/llms.txt' && request.method === 'GET') {
    if (!agents) return text('Not found', 404);
    return new Response(llmsTxt(agents), { headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } });
  }
  if (['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'].includes(url.pathname) && request.method === 'GET') {
    if (!canonicalResource) return text('Not found', 404);
    return Response.json(resource.metadata, { headers });
  }
  if (url.pathname === '/typeahead') return await handleTypeahead(request, { cache: globalThis.caches?.default }) ?? text('Not found', 404);
  if (url.pathname.startsWith('/covers/')) return await bookCover(request, { cache: globalThis.caches?.default }) ?? text('Not found', 404);
  if (url.pathname.startsWith('/avatars/')) return await avatar(request, { cache: globalThis.caches?.default }) ?? text('Not found', 404);
  if (url.pathname === '/mcp/v1' && !demo) return text('Not found', 404);
  const isMcp = url.pathname === '/mcp' || url.pathname === '/mcp/v1';
  if (isMcp && !demo && !canonicalResource) return text('MCP unavailable on this origin', 503);
  const channel = isMcp ? 'mcp' : 'browser';
  const origin = request.headers.get('origin');
  if ((!isMcp && request.method === 'POST' && origin !== url.origin) || (isMcp && origin && origin !== url.origin)) {
    return text('Origin not allowed', 403);
  }
  if (demo && request.method === 'POST' && url.pathname === '/demo') {
    const { reader } = await form(request, z.object({ reader: z.enum(['maya', 'theo', 'priya']) }));
    return redirect('/', cookie(reader, 86_400));
  }
  if (demo && request.method === 'POST' && url.pathname === '/sign-out') return redirect('/', cookie('', 0));
  if (request.method === 'GET' && ['/style.css', '/club-setup.js', '/account-menu.js', '/group-search.js', '/section-prompts.js'].includes(url.pathname)) return env.ASSETS.fetch(request);

  if (request.method === 'GET' && url.pathname === '/connect') return render('Connect your agent', connectView(account.mcpUrl));

  const browser = !demo && !isMcp && browserGateway(env, url);
  if (browser && request.method === 'POST' && url.pathname === '/browser/login') {
    const account = await form(request, z.object({ account: z.string().trim().min(1).max(512) }));
    return browser(request, url.pathname, new URLSearchParams(account).toString());
  }
  if (browser && request.method === 'POST' && url.pathname === '/browser/group-join') {
    const input = await form(request, z.object({ group: z.string().max(512).regex(groupDid), policy: z.enum(['open', 'approval']) }));
    return browser(request, url.pathname, new URLSearchParams(input).toString());
  }
  if (browser && request.method === 'GET' && url.pathname === '/groups/suggest') {
    const query = (url.searchParams.get('q') ?? '').trim();
    if (query.length < 2 || query.length > 100) return Response.json({ groups: [] }, { headers: { ...headers, 'cache-control': 'no-store' } });
    const response = await browser(request, '/browser/group-suggest?' + new URLSearchParams({ q: query }));
    if (!response.ok) return Response.json({ groups: [] }, { status: response.status === 401 ? 401 : 503, headers: { ...headers, 'cache-control': 'no-store' } });
    const { groups } = await response.json();
    return Response.json({ groups: (Array.isArray(groups) ? groups : []).slice(0, 6).map(({ id, name, handle, avatar }) =>
      ({ id, name, handle, ...(typeof avatar === 'string' && avatar.startsWith('/avatars/') && { avatar }) })) },
    { headers: { ...headers, 'cache-control': 'no-store' } });
  }
  if (browser && request.method === 'POST' && url.pathname === '/browser/logout') {
    return browser(request, url.pathname);
  }
  if (browser && request.method === 'POST' && /^\/browser\/club-space\/((write|item|edit|meeting|discussion)\/)?begin$/.test(url.pathname)) {
    if (url.pathname === '/browser/club-space/meeting/begin') {
      const data = await form(request, z.object({
        group: z.string().max(512).regex(groupDid), book: z.string().max(768).optional(), name: z.string().max(100).optional(),
        action: z.literal('plan').optional(), sections: z.string().max(3700).optional(),
        customBook: z.string().max(768).optional(), localStart: z.string().max(16).optional(), timeZone: z.string().max(80).optional(),
        sectionRows: z.array(z.object({ name: z.string().max(100), startPage: z.string().max(6),
          endPage: z.string().max(6) })).max(30).optional(),
        startsAt: z.string().max(40).optional(), sectionName: z.string().max(100).optional(), section: z.string().max(128).optional(),
        startPage: z.string().max(6).optional(), endPage: z.string().max(6).optional(),
        locationKind: z.enum(['online', 'in-person']).optional(), meetingUrl: z.string().max(500).optional(),
        place: z.string().max(300).optional(),
      }), fields => {
        const names = fields.getAll('sectionTitle');
        const starts = fields.getAll('sectionFirst');
        const ends = fields.getAll('sectionLast');
        if (names.length > 30 || starts.length !== names.length || ends.length !== names.length) {
          throw new RequestError(400, 'Check the reading sections and try again');
        }
        for (const key of ['sectionTitle', 'sectionFirst', 'sectionLast']) fields.delete(key);
        return { ...Object.fromEntries(fields), ...(names.length && { sectionRows: names.map((name, index) =>
          ({ name, startPage: starts[index], endPage: ends[index] })) }) };
      });
      const { sectionRows, customBook, ...input } = data;
      if (customBook?.trim()) input.book = customBook.trim();
      if (sectionRows) input.sectionRows = JSON.stringify(sectionRows);
      return browser(request, url.pathname, new URLSearchParams(input).toString());
    }
    const input = await form(request, z.object({ group: z.string().max(512).regex(groupDid),
      action: z.enum(['rename', 'add']).optional(), name: z.string().max(100).optional(), uri: z.string().max(768).optional(),
      retryId: z.string().max(128).optional(),
    }));
    return browser(request, url.pathname, new URLSearchParams(input).toString());
  }
  if (browser && request.method === 'GET' && /^\/browser\/club-space\/((write|item|edit|meeting|discussion)\/)?callback$/.test(url.pathname)) {
    return browser(request, url.pathname + url.search);
  }
  if (browser && ((request.method === 'GET' && /^\/browser\/space-diagnostic(\/callback)?$/.test(url.pathname))
    || (request.method === 'POST' && url.pathname === '/browser/space-diagnostic/begin'))) {
    return browser(request, url.pathname + (request.method === 'GET' ? url.search : ''));
  }
  if (browser && request.method === 'GET' && url.pathname === '/browser/space-consent/callback') {
    return browser(request, url.pathname + url.search);
  }
  if (browser && request.method === 'GET' && url.pathname === '/browser/callback') {
    return browser(request, url.pathname + url.search);
  }
  if (browser && request.method === 'POST') {
    const threadPath = /^\/groups\/([^/]+)\/sections\/([^/]+)(\/finish)?$/.exec(url.pathname);
    if (threadPath) {
      const group = decodeURIComponent(threadPath[1]);
      const section = decodeURIComponent(threadPath[2]);
      if (!groupDid.test(group) || !key.safeParse(section).success) return text('Section unavailable', 404);
      const action = threadPath[3] ? 'finish' : 'post';
      const input = action === 'finish' ? {} : await form(request, z.object({
        text: z.string().trim().min(1).max(2000), parent: z.string().max(1200).optional(),
        requestId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/), spoiler: z.literal('on').optional(),
      }));
      const params = new URLSearchParams({ group, section, action });
      const result = await browser(request, '/browser/discussion?' + params, new URLSearchParams(input).toString());
      return result.status >= 400 ? text('The club discussion change could not be saved.', result.status) : result;
    }
  }
  if (browser && url.pathname === '/shelves/approve') {
    if (request.method === 'POST') {
      const input = await form(request, z.object({ action: z.enum(['continue', 'cancel']) }));
      const result = await browser(request, '/browser/shelves/consent?' + new URLSearchParams(input));
      return result.status === 401 ? redirect('/') : result.status >= 400 ? redirect('/shelves') : result;
    }
    if (request.method === 'GET') {
      const [session, pending] = await Promise.all([browser(request, '/browser/read?view=shelves'), browser(request, '/browser/shelves/consent')]);
      if (session.status === 401) return redirect('/');
      if (!session.ok || !pending.ok) return redirect('/shelves');
      const intent = await pending.json();
      const page = render('Approve shelf access', shelfConsentView(intent), (await session.json()).viewer, '/shelves');
      // Continue redirects to the reader's own PDS approval page.
      page.headers.set('content-security-policy', page.headers.get('content-security-policy').replace("form-action 'self'", "form-action 'self' https:"));
      return page;
    }
  }
  if (browser && url.pathname === '/club-writes/approve') {
    if (request.method === 'POST') {
      const input = await form(request, z.object({ action: z.enum(['continue', 'cancel']) }));
      const result = await browser(request, '/browser/space-consent?' + new URLSearchParams(input));
      return result.status === 401 ? redirect('/') : result.status >= 400 ? redirect('/groups') : result;
    }
    if (request.method === 'GET') {
      const pending = await browser(request, '/browser/space-consent');
      if (pending.status === 401) return redirect('/');
      if (!pending.ok) return redirect('/groups');
      const intent = await pending.json();
      const page = render('Approve club posting', spaceConsentView(intent), intent.viewer, '/groups');
      // Continue redirects to the member's own PDS approval page.
      page.headers.set('content-security-policy', page.headers.get('content-security-policy').replace("form-action 'self'", "form-action 'self' https:"));
      return page;
    }
  }
  if (browser && url.pathname === '/shelves/add') {
    if (request.method === 'POST') {
      const input = await form(request, shelfForm);
      const result = await browser(request, '/browser/shelves/add', new URLSearchParams(input).toString());
      return result.status >= 400 && result.status !== 401 ? text('The book could not be saved.', result.status)
        : result.status === 401 ? redirect('/') : result;
    }
    if (request.method === 'GET') {
      const response = await browser(request, '/browser/read?view=shelves');
      if (response.status === 401) return redirect('/');
      if (!response.ok) return text('Reading data is temporarily unavailable', 503);
      return pickerPage(url, (await response.json()).viewer, render);
    }
  }
  if (browser && request.method === 'POST') {
    const suggestionPath = /^\/groups\/([^/]+)\/suggestions(\/withdraw)?$/.exec(url.pathname);
    if (suggestionPath) {
      const group = decodeURIComponent(suggestionPath[1]);
      if (!groupDid.test(group)) return text('Group unavailable', 404);
      const action = suggestionPath[2] ? 'withdraw' : 'suggest';
      const input = await form(request, action === 'withdraw' ? z.object({ ref: z.string().max(1200) }) : z.object({
        kind: z.enum(['link', 'book']), url: z.string().max(2048).optional(), title: z.string().max(100).optional(),
        uri: z.string().max(768).optional(), hiveId: z.string().regex(/^bk_[A-Za-z0-9_-]{1,128}$/).optional(),
        note: z.string().max(500).optional(), requestId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
      }));
      const result = await browser(request, '/browser/suggestions?' + new URLSearchParams({ group, action }), new URLSearchParams(input).toString());
      return result.status >= 400 ? text('The suggestion could not be saved.', result.status) : result;
    }
  }
  const boundListRoute = env.GROUPS && /^\/groups\/[^/]+\/lists(?:\/[^/]+)?$/.test(url.pathname);
  const calendarPath = /^\/groups\/([^/]+)\/meetups\/([234567abcdefghijklmnopqrstuvwxyz]{13})\.ics$/.exec(url.pathname);
  if (browser && request.method === 'GET' && calendarPath) {
    const group = decodeURIComponent(calendarPath[1]);
    const eventKey = calendarPath[2];
    if (!groupDid.test(group)) return text('Meetup unavailable', 404);
    const response = await browser(request, '/browser/read?' + new URLSearchParams({ view: 'group', group }));
    if (response.status === 401) return redirect('/');
    if (!response.ok) return text('Meetup unavailable', response.status === 404 ? 404 : 503);
    const data = await response.json();
    const club = data.group?.id === group ? data.group.club : undefined;
    const entry = club?.meetings?.find(item => item.eventKey === eventKey);
    if (!entry) return text('Meetup unavailable', 404);
    return new Response(meetupCalendar({ group, ...entry }), { headers: {
      ...headers, 'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': `attachment; filename="collective-${eventKey}.ics"`,
    } });
  }
  if (browser && request.method === 'GET' && !boundListRoute) {
    const groupPath = /^\/groups\/([^/]+)(?:(\/lists)|\/sections\/([^/]+)|(\/club)|(\/suggestions))?$/.exec(url.pathname);
    const group = groupPath ? decodeURIComponent(groupPath[1]) : undefined;
    const section = groupPath?.[3] ? decodeURIComponent(groupPath[3]) : undefined;
    if (section && !key.safeParse(section).success) return text('Section unavailable', 404);
    const views = { '/': 'home', '/groups': 'groups', '/shelves': 'shelves', '/profile': 'profile' };
    const view = group && groupDid.test(group) ? (groupPath[2] ? 'club-lists' : groupPath[5] ? 'club-suggestions' : section ? 'club-thread' : groupPath[4] ? 'group' : 'group-hub') :
      (Object.hasOwn(views, url.pathname) ? views[url.pathname] : undefined);
    if (!view) return text('Not found', 404);
    const params = new URLSearchParams({ view, ...(view === 'groups' && { q: (url.searchParams.get('q') ?? '').slice(0, 100),
      ...(url.searchParams.get('cursor') && { cursor: url.searchParams.get('cursor').slice(0, 1000) }),
      ...(url.searchParams.get('clubs') === '1' && { clubs: '1' }) }), ...(group && { group }), ...(section && { section }),
      ...(section && url.searchParams.get('spoilers') === 'show' && { spoilers: 'show' }) });
    const response = await browser(request, '/browser/read?' + params);
    if (response.status === 401) {
      if (view !== 'home') return redirect('/');
      const page = render('Sign in', signInView({ failed: url.searchParams.get('signin') === 'failed', reason: url.searchParams.get('reason'),
        agents: agents ? forAgentsBlock(agents) : '' }),
        undefined, undefined, 200, { standalone: true });
      page.headers.set('content-security-policy', headers['content-security-policy'].replace("form-action 'self'", "form-action 'self' https:")
        + "; script-src 'self'; connect-src 'self'");
      return page;
    }
    if (response.status === 404) return text('Group unavailable', 404);
    if (response.status === 403 && ['club-lists', 'club-thread', 'club-suggestions'].includes(view)) return text('Sign out and sign in again to approve private club access.', 403);
    if (!response.ok) return text('Reading data is temporarily unavailable', 503);
    const data = await response.json();
    const note = data.incomplete ? '<p role="status">Some group or reading data is temporarily unavailable.</p>' : '';
    if (view === 'home') {
      const cache = globalThis.caches?.default;
      const deadline = timer(feedDeadline);
      const [profile, reading, shelf] = await Promise.all([within(viewerProfile(data.viewer.id), deadline),
        homeReading(data.viewer.id, data.group, { cache, deadline }), within(readingShelf(data.viewer.id, { cache }), deadline, [])]);
      return render('Home', note + home(data.viewer, data.groups, data.group, { profile, reading, shelf, canWrite: data.spaceWrites?.progress?.canAsk === true,
        all: url.searchParams.get('reading') === 'all' }), data.viewer, '/');
    }
    if (view === 'groups') {
      const page = render('Groups', note + groupsView(data.groups, { setupGroup: data.setupGroup, directory: data.directory, join: url.searchParams.get('join') })
        + (data.directory ? '<script src="/group-search.js" defer></script>' : ''), data.viewer, '/groups');
      // Signed-in pages already allow same-origin scripts; suggestions also need same-origin fetch.
      if (data.directory) page.headers.set('content-security-policy', page.headers.get('content-security-policy') + "; connect-src 'self'");
      return page;
    }
    if (view === 'profile') {
      const page = render('Profile', profileView(data.viewer, data.shelves, { profile: data.profile, groups: data.groups,
        incomplete: data.incomplete, shelf: url.searchParams.get('shelf') }), data.viewer, '/profile');
      page.headers.set('content-security-policy', page.headers.get('content-security-policy').replace("img-src 'self'", "img-src 'self' https://cdn.bsky.app"));
      return page;
    }
    if (view === 'shelves') return render('Shelves', shelfNotice(url) + shelvesView(data.viewer, data.shelves, false), data.viewer, '/shelves');
    if (view === 'club-thread') return render('Discussion', spaceNotice(url.searchParams.get('space')) + threadView(data.group, data.thread,
      { readOnly: data.spaceWrites?.response?.canAsk !== true, spaceWrites: data.spaceWrites?.response?.canAsk === true,
        canFinish: data.spaceWrites?.progress?.canAsk === true, viewer: data.viewer }), data.viewer, '/groups');
    if (view === 'club-suggestions') return render('Book suggestions', spaceNotice(url.searchParams.get('space')) + suggestionsView(data.group, data, { status: url.searchParams.get('suggestion'),
      search: url.searchParams.has('q') ? await bookSearch(url) : undefined }), data.viewer, '/groups');
    if (view === 'club-lists') return render('Group lists', groupListsView(data.group, data.groupLists, { readOnly: true, editStatus: url.searchParams.get('list-edit') }), data.viewer, '/groups');
    const lists = data.hasSuggestions ? `<p class="club-link"><a href="/groups/${encodeURIComponent(data.group.id)}/suggestions">Book suggestions</a> · Members suggest books for the next pick.</p>` : '';
    const status = url.searchParams.get('club-space');
    const statusNotice = status === 'discussion-ready' ? '<p role="status">Discussion Space ready. Members can now post.</p>'
      : status === 'ready' ? '<p role="status">Schedule Space ready.</p>'
      : status === 'item-approved' ? '<p role="status">MCP rehearsal item approved for ten minutes.</p>' : status === 'list-ready' ? '<p role="status">Rehearsal list created.</p>'
      : status === 'other-account' ? '<p role="alert">Approve this in Grain as a group admin. You may be signed in to Grain as another account: switch accounts in Grain, then try again.</p>'
      : status === 'failed' ? '<p role="alert">Space setup could not be completed. Approve this in Grain as a group admin (you may be signed in as another account), then try again.</p>' : '';
    const groupField = `<input type="hidden" name="group" value="${h(data.group.id)}">`;
    let setup = '';
    if (data.canSetUpSpace && data.scheduleSpace) {
      // Production: one compact status line, with a button only for what's missing.
      const spaces = data.clubSpaces ?? {};
      const mark = (label, ready) => ready === true ? `${label} ✓` : ready === false ? `${label}: not set up` : `${label}: couldn't check`;
      const parts = [mark('Schedule', spaces.schedule), ...(data.canSetUpDiscussion ? [mark('Discussion', spaces.discussion)] : [])];
      const missing = (spaces.schedule !== true ? `<form method="post" action="/browser/club-space/begin">${groupField}<button>Create schedule Space</button></form>` : '')
        + (data.canSetUpDiscussion && spaces.discussion !== true ? `<form method="post" action="/browser/club-space/discussion/begin">${groupField}<button>Create discussion Space</button></form>` : '');
      setup = `<section class="panel manage-club" id="club-space" aria-label="Manage club"><p class="club-status"><strong>Manage club</strong> · ${parts.map(h).join(' · ')}</p>
${statusNotice}${missing}</section>`;
    } else if (data.canSetUpSpace) {
      const spaceLabel = data.rehearsalSpace ? 'Private rehearsal Space' : 'Private club Space';
      setup = `<section class="panel" id="club-space"><h2>${spaceLabel}</h2>
${data.clubSpaceVerifiedAt ? `<p role="status">${spaceLabel} verified.</p>` : ''}${statusNotice}
<form method="post" action="/browser/club-space/begin">${groupField}<button>Create ${spaceLabel}</button></form>
${data.canSeedRehearsal && data.clubSpaceVerifiedAt ? `<form method="post" action="/browser/club-space/write/begin">${groupField}<button>Create rehearsal list</button></form>` : ''}
${data.canSetUpDiscussion ? `<form method="post" action="/browser/club-space/discussion/begin">${groupField}<button>Create discussion Space</button></form>` : ''}
${data.canApproveItem ? `<form method="post" action="/browser/club-space/item/begin">${groupField}<button>Approve MCP rehearsal item</button></form>` : ''}</section>`;
    }
    if (view === 'group-hub') return render(data.group.name,
      note + groupHubView(data.group, { origin: url.origin, setup, hasLists: data.hasClubLists, lists: data.listSummaries, hasSuggestions: data.hasSuggestions,
        suggestions: Array.isArray(data.suggestionPreview) ? data.suggestionPreview : [],
        actions: { schedule: data.canScheduleReading === true, suggest: data.spaceWrites?.suggest?.canAsk === true,
          newList: data.canManageLists === true ? 'settings' : data.canSeedRehearsal && data.clubSpaceVerifiedAt ? 'rehearsal' : '' } }),
      data.viewer, '/groups');
    const meetingStatus = url.searchParams.get('meeting');
    const meetingNotice = meetingStatus === 'plan-saved' ? '<p role="status">Club book and reading sections saved.</p>'
      : meetingStatus === 'saved' ? '<p role="status">Meetup saved.</p>'
      : meetingStatus === 'other-account' ? '<p role="alert">Approve this in Grain as a group admin. You may be signed in to Grain as another account: switch accounts in Grain, then try again.</p>'
      : meetingStatus === 'location' ? '<p role="alert">Choose where the meetup is: Online with an https meeting link, or In person with an address or place name.</p>'
      : meetingStatus === 'failed' ? '<p role="alert">This could not be saved. Check the book and date, and approve it in Grain as a group admin (you may be signed in as another account).</p>' : '';
    const readingPlan = data.group.readingPlan;
    const sectionRow = `<fieldset class="club-section-fields"><legend>Reading section</legend>
<label>Section name <input name="sectionTitle" maxlength="100"></label>
<label>First page <input name="sectionFirst" type="number" min="1" max="100000"></label>
<label>Last page <input name="sectionLast" type="number" min="1" max="100000"></label></fieldset>`;
    const planForm = data.canSetReadingPlan ? `<section class="panel"><h2>Choose the club book</h2>
<form method="post" action="/browser/club-space/meeting/begin">
<input type="hidden" name="group" value="${h(data.group.id)}">
<input type="hidden" name="action" value="plan">
${data.bookChoices?.length ? `<label>Book from your BookHive shelves <select name="book">
<option value="">Choose a book</option>${data.bookChoices.map(book => `<option value="${h(book.uri)}">${h(book.title)} · ${h(book.authors)}</option>`).join('')}</select></label>
<label>Or paste a BookHive AT URI <input name="customBook" maxlength="768"></label>`
  : '<label>BookHive book AT URI <input name="book" required maxlength="768"></label>'}
<p>Enter the sections in reading order. Page ranges are optional.</p>
<div data-section-rows>${sectionRow.repeat(3)}</div>
<template data-section-template>${sectionRow}</template>
<button type="button" data-add-section hidden>Add a section</button>
<button>Approve reading plan</button></form></section>` : '';
    const firstMeeting = data.canScheduleFirstMeeting && (!data.scheduleSpace || data.group.club) ? `<details class="panel" id="schedule-reading"${url.searchParams.get('schedule') === '1' ? ' open' : ''}><summary>${data.group.club?.meeting ? 'Schedule another meetup' : 'Schedule the first meetup'}</summary>
<form method="post" action="/browser/club-space/meeting/begin">
<input type="hidden" name="group" value="${h(data.group.id)}">
${data.group.club ? '' : '<label>BookHive book AT URI <input name="book" required maxlength="768"></label>'}
<label>Meeting name <input name="name" required maxlength="100"></label>
<label>Meetup date and time <input name="localStart" type="datetime-local" required></label>
<label>Time zone <select name="timeZone" required data-time-zone>${timeZones.map(zone => `<option${zone === 'America/Los_Angeles' ? ' selected' : ''}>${zone}</option>`).join('')}</select></label>
${locationFields()}
${readingPlan ? `<label>Reading section <select name="section" required>
${readingPlan.sections.map(section => `<option value="${h(section.id)}">${h(section.name)}</option>`).join('')}</select></label>`
  : `<label>Reading section <input name="sectionName" required maxlength="100"></label>
<label>First page <input name="startPage" type="number" min="1" max="100000"></label>
<label>Last page <input name="endPage" type="number" min="1" max="100000"></label>`}
<button>Schedule meetup</button></form></details>` : '';
    const page = render(data.group.name, note + `<p><a href="/groups/${encodeURIComponent(data.group.id)}">← ${h(data.group.name)}</a></p>`
      + groupView(data.group, undefined, { readOnly: true, manage: setup + lists + planForm + firstMeeting, notice: meetingNotice })
      + (planForm || firstMeeting ? '<script src="/club-setup.js" defer></script>' : ''), data.viewer, '/groups');
    return page;
  }

  let service;
  try {
    const actor = demo ? demoActor(request, channel) : undefined;
    service = demo ? actor && demoService(env, actor) :
      (!isMcp || /^Bearer [A-Za-z0-9._~+/-]+=*$/i.test(request.headers.get('authorization') ?? ''))
      && await liveService(env, request, channel, resource, { timing: isMcp ? (ms, header) => {
        pageTimings.get(request)?.push(`issuer;dur=${Math.round(ms)}`, ...allowedTimings(header));
      } : undefined });
  } catch (error) {
    if (!(error instanceof RequestError) || error.status !== 401) throw error;
  }
  if (!service) {
    if (isMcp) return new Response(resource ? unauthorizedBody(resource) : 'Authorization required', { status: 401, headers: { ...headers,
      ...(resource && { 'content-type': 'application/json' }), 'www-authenticate': resource
      ? `Bearer resource_metadata="${resource.metadataUrl}", scope="${resource.metadata.scopes_supported.join(' ')}"`
      : 'Bearer' } });
    if (request.method === 'GET' && url.pathname === '/') return render('Sign in', welcome(demo));
    return text('Authorization required', 401);
  }
  if (isMcp) return mcp(request, service);

  const viewer = await service.viewer();
  const [one, two, three, four, beyond] = url.pathname.split('/').slice(1).map(decodeURIComponent);
  if (beyond !== undefined) return text('Not found', 404);
  const method = request.method;
  if (method === 'GET' && url.pathname === '/') {
    const groups = await service.groups();
    const first = groups.length ? await service.group(groups[0].id) : undefined;
    const shelf = (await service.shelves()).statuses.filter(book => book.value.status?.endsWith('#reading'));
    return render('Home', home(viewer, groups, first, { reading: { source: 'members', items: memberReading(viewer.id, first) }, shelf,
      all: url.searchParams.get('reading') === 'all' }), viewer, '/');
  }
  if (method === 'GET' && one === 'profile' && two === undefined) {
    return render('Profile', profileView(viewer, await service.shelves(), { groups: await service.groups(), shelf: url.searchParams.get('shelf') }), viewer, '/profile');
  }
  if (method === 'GET' && one === 'shelves' && two === undefined) {
    return render('Shelves', shelfNotice(url) + shelvesView(viewer, await service.shelves(), demo), viewer, '/shelves');
  }
  if (demo && one === 'shelves' && two === 'add' && three === undefined) {
    if (method === 'GET') return pickerPage(url, viewer, render);
    if (method === 'POST') {
      await form(request, shelfForm);
      return redirect('/shelves?book=preview');
    }
  }
  if (demo && one === 'list-policy' && method === 'POST' && key.safeParse(two).success && listKey.safeParse(three).success
    && four === undefined) {
    const input = await form(request, z.object({ kind: z.enum(['anyMember', 'selectedRoles', 'specificPeople']), who: z.string().max(4096) }));
    await service.setGroupListPolicy(two, three, contributionPolicy(input));
    return redirect(`/groups/${two}/settings`);
  }
  if (demo && method === 'POST' && one === 'section-progress' && key.safeParse(two).success
    && key.safeParse(three).success && four === undefined) {
    await service.finishSection(two, three);
    return redirect(`/groups/${two}/sections/${three}`);
  }
  if (one === 'groups') {
    if (method === 'GET' && two === undefined) return render('Groups', groupsView(await service.groups()), viewer, '/groups');
    if (!(demo ? key.safeParse(two).success : groupDid.test(two ?? ''))) return text('Not found', 404);
    if (demo && method === 'GET' && three === 'settings' && four === undefined) {
      const settings = await service.groupListSettings(two);
      const group = await service.group(two);
      return render('Group settings', groupListSettingsView(group, settings), viewer, '/groups');
    }
    if (service.groupLists && three === 'lists') {
      if (method === 'GET' && four === undefined) {
        const group = await service.group(two);
        const data = await service.groupLists(two);
        const filters = url.searchParams.has('q') ? listSearch.safeParse({
          query: url.searchParams.get('q'), kind: url.searchParams.get('kind') || undefined,
        }) : undefined;
        if (filters && !filters.success) throw new RequestError(400, 'Enter a search of up to 100 characters');
        const choices = filters && service.searchListItems ? (await service.searchListItems(two, filters.data)).items : [];
        return render('Group lists', groupListsView(group, { ...data, choices, filters: filters?.data, canSearch: !!service.searchListItems }), viewer, '/groups');
      }
      if (service.createGroupList && method === 'POST' && four === undefined) {
        const { list, name, ...input } = await form(request, z.object({ list: listKey, name: listName,
          kind: z.enum(['anyMember', 'selectedRoles', 'specificPeople']), who: z.string().max(4096) }));
        await service.createGroupList(two, { list, name, policy: contributionPolicy(input) });
        return redirect(`/groups/${encodeURIComponent(two)}/lists`);
      }
      if (method === 'POST' && listKey.safeParse(four).success) {
        const input = await form(request, z.object({ reference: z.string().max(768), url: z.string().max(2048),
          title: z.string().max(100), retryId }));
        const selected = input.reference ? { kind: input.reference.includes('/live.voxport.podcast.episode/') ? 'podcastEpisode' : 'book',
          uri: input.reference } : { kind: 'link', url: input.url, title: input.title };
        const source = listSource.safeParse(selected);
        if (!source.success) throw new RequestError(400, 'Choose a book or episode, or enter a titled HTTPS link');
        await service.addGroupListItem(two, four, source.data, input.retryId);
        return redirect(`/groups/${encodeURIComponent(two)}/lists`);
      }
    }
    if (method === 'GET' && three === undefined) {
      const group = await service.group(two);
      return render(group.name, groupView(group, await service.shelves()), viewer, '/groups');
    }
    if (demo && method === 'POST' && three === 'meeting' && four === undefined) {
      const page = z.preprocess(value => value === '' ? undefined : Number(value), z.number().int().optional());
      const { locationKind, meetingUrl, place, ...input } = await form(request, z.object({ book: key, name: z.string(), startsAt: z.string(),
        sectionName: z.string(), startPage: page, endPage: page, locationKind: z.string().optional(), meetingUrl: z.string().optional(), place: z.string().optional() }));
      const meeting = meetingInput.safeParse({ ...input, location: formLocation({ locationKind, meetingUrl, place }) });
      if (!meeting.success) throw new RequestError(400, 'Enter a meeting, a start time with a time zone, a location (an https link or a place), and a valid reading section');
      await service.scheduleMeeting(two, meeting.data);
      return redirect(`/groups/${encodeURIComponent(two)}`);
    }
    if (method === 'POST' && three === 'list' && four === undefined) {
      const input = await form(request, z.object({ book: key }));
      await service.add(two, input.book);
      return redirect(`/groups/${two}`);
    }
    if (three === 'sections' && key.safeParse(four).success) {
      if (method === 'GET') {
        const group = await service.group(two);
        return render(group.name, threadView(group, await service.thread(two, four), { demo: true }), viewer, '/groups');
      }
      if (method === 'POST') {
        const { spoiler, ...input } = await form(request, post.extend({ spoiler: z.literal('on').optional() }));
        await service.post(two, four, { ...input, spoiler: spoiler === 'on' });
        return redirect(`/groups/${two}/sections/${four}`);
      }
    }
  }
  if (one === 'books' && key.safeParse(two).success && four === undefined) {
    if (method === 'GET' && three === undefined) {
      const book = await service.book(two);
      const own = (await service.shelves()).statuses.some(({ id }) => id === two);
      return render(book.value.title, bookView(book, own), viewer);
    }
    if (method === 'POST' && three === 'review') {
      const input = await form(request, z.object({ stars: z.preprocess((value) => value === '' ? undefined : value, stars.optional()), review }));
      await service.review(two, input.stars, input.review);
      return redirect(`/books/${two}`);
    }
  }
  return text('Not found', 404);
}

const routes = {
  async fetch(request, env) {
    const timings = [];
    pageTimings.set(request, timings);
    try {
      const response = await handler(request, env);
      if (!timings.length) return response;
      const timed = new Response(response.body, response);
      timed.headers.set('server-timing', timings.join(', '));
      return timed;
    } catch (error) {
      if (error instanceof RequestError) return html('Request unavailable', `<h1>${h(error.message)}</h1><a href="/">Return home</a>`, undefined, undefined, error.status);
      if (error instanceof URIError) return text('Invalid path', 400);
      return text('Request unavailable', 500);
    }
  },
};

export default {
  async fetch(request, env) {
    const response = await routes.fetch(request, env);
    const secured = new Response(response.body, response);
    secured.headers.set("Strict-Transport-Security", "max-age=31536000");
    secured.headers.set("X-Content-Type-Options", "nosniff");
    if (!secured.headers.has("Referrer-Policy")) {
      secured.headers.set("Referrer-Policy", "no-referrer");
    }
    return secured;
  },
};
