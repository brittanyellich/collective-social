import { rehearsalListEdit } from './rehearsal-list-editor.mjs';
import { scopeList } from './scope-list.mjs';
import { diagnosticHeader } from './discussion-diagnostic.mjs';
import { discussionDiagnostic } from './space-club-discussion.mjs';
import { rehearsalList } from './club-space-rehearsal.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { catalogBookUri } from './book-cover.mjs';
import { addToShelf, canWriteShelf, shelfIntent } from './book-shelf.mjs';

const sessionName = '__Host-collective-browser';
const attemptName = '__Host-collective-browser-attempt';
const consentName = '__Host-collective-shelf-consent';
const spaceConsentName = '__Host-collective-space-consent';
const spaceAttemptName = '__Host-collective-space-attempt';
const cookieAge = 400 * 86400;
const opaqueId = /^[a-zA-Z0-9_-]{43}$/;
const newId = () => randomBytes(32).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const defaults = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function cookie(request, name) {
  const match = (request.headers.get('cookie') ?? '').split(';').map(value => value.trim())
    .find(value => value.startsWith(name + '='))?.slice(name.length + 1);
  return opaqueId.test(match ?? '') ? match : undefined;
}

function setCookie(name, value, seconds) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;
}

function redirect(location, ...cookies) {
  const headers = new Headers({ ...defaults, location });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, { status: 303, headers });
}

export function browserSessions({ origin, attempts, sessions, resolveAccountId, clientFor, client, scope = 'atproto', read, club, directory, shelf, pdsDiagnostic }) {
  // One shelf write at a time per reader, so a double submit can't create two records.
  const shelfLocks = new Map();
  async function writeShelf(actor, session, intent) {
    const previous = shelfLocks.get(actor) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(() => addToShelf({ actor, session, intent, catalogBook: shelf.catalogBook }));
    shelfLocks.set(actor, current);
    try {
      return await current;
    } finally {
      if (shelfLocks.get(actor) === current) shelfLocks.delete(actor);
    }
  }
  const shelfNotice = result => '/shelves?book=' + result.action;
  // A refused or mismatched shelf approval: the pending book is already consumed,
  // and the existing browser session is left as it was.
  const declined = (_saved, reason, error) => {
    // Only our own reason and the error class; never OAuth or upstream detail.
    console.error('shelf approval failed', reason, error ? error.constructor?.name ?? 'Error' : '');
    return redirect('/shelves?book=' + reason, setCookie(attemptName, '', 0));
  };
  const callback = new URL('/browser/callback', origin);
  const failure = (reason = 'unknown', error) => {
    console.error('browser sign-in failed', reason, error?.message ?? '');
    return redirect('/?signin=failed&reason=' + reason, setCookie(attemptName, '', 0));
  };
  const setupKey = () => JSON.stringify([club.group, ...(club.schedule ? ['schedule'] : [!!club.rehearsal])]);
  const denied = () => new Response(null, { status: 401, headers: defaults });

  // First club write: the pending write waits server side behind an opaque cookie,
  // and runs once after the member approves that club's write grant.
  const spaceWrite = club?.spaceWrite;
  const spaceNeed = intent => intent.kind === 'discussion' ? (intent.action === 'finish' ? 'progress' : 'response') : intent.action;
  const spacePage = intent => '/groups/' + encodeURIComponent(intent.group)
    + (intent.kind === 'discussion' ? '/sections/' + encodeURIComponent(intent.section) : '/suggestions');
  const spaceDeclined = (intent, reason, error, ...cookies) => {
    // Only our own reason and the error class; never OAuth or upstream detail.
    console.error('club write approval failed', reason, error ? error.constructor?.name ?? 'Error' : '');
    return redirect(spacePage(intent) + '?space=' + reason, setCookie(spaceAttemptName, '', 0), ...cookies);
  };
  async function runSpaceWrite(saved, intent) {
    if (intent.kind === 'discussion') {
      const result = await read(saved, 'group', intent.group);
      await club.writeThread({ actor: saved.actor, group: intent.group, section: intent.section, agenda: result.group,
        input: intent.input, finish: intent.action === 'finish' });
      return spacePage(intent);
    }
    const service = await club.suggestions(saved.actor, intent.action);
    if (intent.action === 'withdraw') await service.withdraw(intent.group, intent.fields.ref);
    else await service.suggest(intent.group, intent.fields);
    return spacePage(intent) + '?suggestion=' + (intent.action === 'withdraw' ? 'withdrawn' : 'saved');
  }
  // Returns a redirect when the write has to wait for approval, or undefined to write now.
  async function gateSpaceWrite(saved, intent) {
    if (!spaceWrite) return;
    const need = spaceNeed(intent);
    if (!await spaceWrite.canAsk(saved.actor, intent.group, need)) return new Response(null, { status: 403, headers: defaults });
    if (await spaceWrite.has(saved.actor, intent.group, need)) return;
    const id = newId();
    await attempts.set(hash('space-consent:' + id), { actor: saved.actor, ...intent });
    return redirect('/club-writes/approve', setCookie(spaceConsentName, id, 600));
  }

  // canAskSpaceWrite: a current member the Space policy lets write, so the controls show.
  // hasSpaceWrite: a granted write session (per-group or older static scope), so writes go straight through.
  // Derived per control: each write needs its own scope, so a session holding only
  // some of the older static scopes asks only for what's missing.
  async function spaceWriteFlags(actor, group, needs) {
    const entries = await Promise.all(needs.map(async need => {
      if (!spaceWrite) return [need, { canAsk: false, has: false }];
      const [canAsk, has] = await Promise.all([spaceWrite.canAsk(actor, group, need).catch(() => false),
        spaceWrite.has(actor, group, need).catch(() => false)]);
      return [need, { canAsk, has: canAsk && has }];
    }));
    const spaceWrites = Object.fromEntries(entries);
    return { spaceWrites, canAskSpaceWrite: entries.some(([, flag]) => flag.canAsk),
      hasSpaceWrite: entries.length > 0 && entries.every(([, flag]) => flag.has) };
  }

  async function current(request) {
    const id = cookie(request, sessionName);
    if (!id) return;
    const saved = await sessions.get(hash(id));
    if (!saved) return;
    try {
      const pds = await client.restore(saved.actor);
      if (pds.did !== saved.actor) return;
      const response = await pds.fetchHandler('/xrpc/com.atproto.server.getSession', { method: 'GET', redirect: 'error' });
      if (response.ok) {
        const account = await response.json();
        if (account.did === saved.actor) return { ...saved, name: account.handle };
      }
    } catch {
      // A temporary PDS outage should not erase the durable session.
    }
  }

  return async function handle(request) {
    const url = new URL(request.url);
    if (url.origin !== callback.origin) return new Response(null, { status: 404, headers: defaults });
    if (request.method === 'POST' && request.headers.get('origin') !== origin) {
      return new Response(null, { status: 403, headers: defaults });
    }
    if (request.method === 'POST' && url.pathname === '/browser/login') {
      const value = await request.text();
      if (value.length > 4096 || request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
        return failure('request');
      }
      try {
        const actor = await resolveAccountId(new URLSearchParams(value).get('account'));
        if (!actor) return failure('account');
        const attempt = newId();
        const authorization = await clientFor({ actor, attempt }).authorize(actor, {
          scope, state: attempt, redirect_uri: callback.href,
        });
        await attempts.set(hash(attempt), { actor });
        return redirect(authorization.href, setCookie(attemptName, attempt, 600));
      } catch (error) {
        return failure('start', error);
      }
    }
    if (shelf && request.method === 'POST' && url.pathname === '/browser/shelves/add') {
      const saved = await current(request);
      if (!saved) return denied();
      const body = await request.text();
      const intent = body.length <= 1024 ? shelfIntent(Object.fromEntries(new URLSearchParams(body))) : undefined;
      if (!intent) return new Response(null, { status: 400, headers: defaults });
      let session;
      try {
        session = await client.restore(saved.actor);
      } catch {
        // No usable session: re-consent below signs in again.
      }
      try {
        if (!session || !await canWriteShelf(session, saved.actor)) {
          // Sessions from before shelf writes: keep the pending book server side and
          // explain the new permission before sending the reader to approve it.
          const consent = newId();
          await attempts.set(hash('shelf-consent:' + consent), { actor: saved.actor, pendingShelf: intent });
          return redirect('/shelves/approve', setCookie(consentName, consent, 600));
        }
        const result = await writeShelf(saved.actor, session, intent);
        read?.forget?.();
        return redirect(shelfNotice(result));
      } catch (error) {
        return redirect('/shelves?book=' + (error?.status === 404 ? 'unavailable' : 'failed'));
      }
    }
    if (shelf && url.pathname === '/browser/shelves/consent' && ['GET', 'POST'].includes(request.method)) {
      const saved = await current(request);
      if (!saved) return denied();
      const consent = cookie(request, consentName);
      const key = consent && hash('shelf-consent:' + consent);
      const pending = key && await (request.method === 'POST' ? attempts.take(key) : attempts.get(key));
      const clear = setCookie(consentName, '', 0);
      if (!pending || pending.actor !== saved.actor) {
        return request.method === 'GET' ? new Response(null, { status: 404, headers: defaults }) : redirect('/shelves', clear);
      }
      if (request.method === 'GET') {
        const book = await shelf.catalogBook(pending.pendingShelf.hiveId).catch(() => undefined);
        return Response.json({ ...pending.pendingShelf, title: book?.title }, { headers: defaults });
      }
      if (url.searchParams.get('action') !== 'continue') return redirect('/shelves?book=cancelled', clear);
      try {
        const attempt = newId();
        const authorization = await clientFor({ actor: saved.actor, attempt }).authorize(saved.actor, {
          scope, state: attempt, redirect_uri: callback.href,
        });
        await attempts.set(hash(attempt), pending);
        return redirect(authorization.href, clear, setCookie(attemptName, attempt, 600));
      } catch {
        return redirect('/shelves?book=failed', clear);
      }
    }
    if (spaceWrite && url.pathname === '/browser/space-consent' && ['GET', 'POST'].includes(request.method)) {
      const saved = await current(request);
      if (!saved) return denied();
      const consent = cookie(request, spaceConsentName);
      const key = consent && hash('space-consent:' + consent);
      const pending = key && await (request.method === 'POST' ? attempts.take(key) : attempts.get(key));
      const clear = setCookie(spaceConsentName, '', 0);
      if (!pending || pending.actor !== saved.actor) {
        return request.method === 'GET' ? new Response(null, { status: 404, headers: defaults }) : redirect('/', clear);
      }
      if (request.method === 'GET') {
        const result = await read(saved, 'group', pending.group).catch(() => undefined);
        return Response.json({ viewer: result?.viewer ?? { id: saved.actor, name: saved.name ?? saved.actor },
          group: { id: pending.group, name: result?.group?.name }, kind: pending.kind, action: pending.action }, { headers: defaults });
      }
      if (url.searchParams.get('action') !== 'continue') return redirect(spacePage(pending) + '?space=cancelled', clear);
      const need = spaceNeed(pending);
      if (!await spaceWrite.canAsk(saved.actor, pending.group, need)) return redirect(spacePage(pending) + '?space=unavailable', clear);
      try {
        if (await spaceWrite.has(saved.actor, pending.group, need)) return redirect(await runSpaceWrite(saved, pending), clear);
        const attempt = newId();
        const authorization = await spaceWrite.clientFor({ actor: saved.actor, attempt }).authorize(saved.actor, {
          scope: spaceWrite.scope, state: attempt, redirect_uri: spaceWrite.redirectUri,
        });
        await attempts.set(hash('space-attempt:' + attempt), pending);
        return redirect(authorization.href, clear, setCookie(spaceAttemptName, attempt, 600));
      } catch (error) {
        return spaceDeclined(pending, 'failed', error, clear);
      }
    }
    if (spaceWrite && request.method === 'GET' && url.pathname === '/browser/space-consent/callback') {
      const attempt = cookie(request, spaceAttemptName);
      const intent = attempt && url.searchParams.has('state') ? await attempts.take(hash('space-attempt:' + attempt)) : undefined;
      if (!intent) return redirect('/?space=expired', setCookie(spaceAttemptName, '', 0));
      let session;
      try {
        ({ session } = await (async () => {
          const result = await spaceWrite.clientFor({ actor: intent.actor, attempt })
            .callback(url.searchParams, { redirect_uri: spaceWrite.redirectUri });
          if (result.state !== attempt) throw Object.assign(new Error('state'), { reason: 'failed', session: result.session });
          return result;
        })());
      } catch (error) {
        await error?.session?.signOut().catch(() => {});
        const reason = error?.reason ?? (url.searchParams.has('error') ? 'declined'
          : error?.message === 'Unexpected OAuth account' ? 'other-account' : 'failed');
        return spaceDeclined(intent, reason, error);
      }
      const drop = async reason => {
        await session.signOut().catch(() => {});
        return spaceDeclined(intent, reason);
      };
      const token = await session.getTokenInfo().catch(() => undefined);
      if (!token || session.did !== intent.actor || token.sub !== intent.actor) return drop('other-account');
      const granted = scopeList(token.scope);
      if (spaceWrite.scope.split(' ').some(value => !granted.includes(value))) return drop('declined');
      const saved = await current(request);
      if (saved?.actor !== intent.actor) return drop('other-account');
      if (!await spaceWrite.canAsk(saved.actor, intent.group, spaceNeed(intent))) return drop('unavailable');
      try {
        const next = await runSpaceWrite(saved, intent);
        read?.forget?.();
        return redirect(next, setCookie(spaceAttemptName, '', 0));
      } catch (error) {
        return spaceDeclined(intent, 'failed', error);
      }
    }
    if (request.method === 'GET' && url.pathname === callback.pathname) {
      const attempt = cookie(request, attemptName);
      if (!attempt || !url.searchParams.has('state')) return failure('expired');
      const saved = await attempts.take(hash(attempt));
      if (!saved) return failure('expired');
      try {
        const { session, state } = await clientFor({ actor: saved.actor, attempt })
          .callback(url.searchParams, { redirect_uri: callback.href });
        const token = await session.getTokenInfo();
        if (state !== attempt) return saved.pendingShelf ? declined(saved, 'failed') : failure('account');
        if (session.did !== saved.actor || token.sub !== saved.actor) return saved.pendingShelf ? declined(saved, 'other-account') : failure('account');
        const granted = scopeList(token.scope);
        const missing = scope.split(' ').filter(value => !granted.includes(value));
        if (scope !== 'atproto' && missing.length) {
          return saved.pendingShelf ? declined(saved, 'declined') : failure('permissions', { message: 'missing ' + missing.join(' ') });
        }
        const previous = cookie(request, sessionName);
        const { pendingShelf, ...signedIn } = saved;
        if (pendingShelf && (!previous || (await sessions.get(hash(previous)))?.actor !== saved.actor)) return declined(saved, 'other-account');
        if (previous) await sessions.del(hash(previous));
        const id = newId();
        await sessions.set(hash(id), signedIn);
        let next = '/';
        if (pendingShelf && shelf) {
          try {
            next = shelfNotice(await writeShelf(saved.actor, session, pendingShelf));
            read?.forget?.();
          } catch (error) {
            next = '/shelves?book=' + (error?.status === 404 ? 'unavailable' : 'failed');
          }
        }
        return redirect(next, setCookie(sessionName, id, cookieAge), setCookie(attemptName, '', 0));
      } catch (error) {
        if (saved.pendingShelf) return declined(saved, url.searchParams.has('error') ? 'declined' : 'failed', error);
        return failure(url.searchParams.has('error') ? 'denied' : 'callback', error);
      }
    }
    if (pdsDiagnostic && /^\/browser\/space-diagnostic(\/(begin|callback))?$/.test(url.pathname)) {
      if (!pdsDiagnostic.active()) return new Response(null, { status: 404, headers: defaults });
      const id = cookie(request, sessionName);
      const saved = id && await current(request);
      return pdsDiagnostic.handle(request, saved && { actor: saved.actor, browserSession: hash(id) });
    }
    if (request.method === 'GET' && url.pathname === '/browser/session') {
      const saved = await current(request);
      return saved ? Response.json({ id: saved.actor }, { headers: defaults }) : denied();
    }
    if (club && url.pathname.startsWith('/browser/club-space/')) {
      const saved = await current(request);
      if (!saved) return denied();
      const write = url.pathname.startsWith('/browser/club-space/write/');
      const edit = url.pathname.startsWith('/browser/club-space/edit/');
      const item = url.pathname.startsWith('/browser/club-space/item/');
      const meeting = url.pathname.startsWith('/browser/club-space/meeting/');
      const discussion = url.pathname.startsWith('/browser/club-space/discussion/');
      const flow = discussion ? club.discussion : meeting ? club.meeting : edit ? club.edit : item ? club.item : write ? club.write : club;
      if (!flow) return new Response(null, { status: 404, headers: defaults });
      try {
        if (request.method === 'POST' && url.pathname.endsWith('/begin')) {
          const body = await request.text();
          if (body.length > (meeting ? 48000 : 1024)) return new Response(null, { status: 400, headers: defaults });
          const fields = new URLSearchParams(body);
          const group = fields.get('group');
          fields.delete('group');
          const intent = edit ? rehearsalListEdit.parse(Object.fromEntries(fields)) : undefined;
          if (intent?.action === 'rename' && !club.edit.canRename) {
            return new Response(null, { status: 403, headers: defaults });
          }
          const approval = await flow.begin(saved.actor, group, meeting ? Object.fromEntries(fields) : intent);
          return redirect(approval.href);
        }
        if (request.method === 'GET' && url.pathname.endsWith('/callback')) {
          const outcome = await flow.complete(saved.actor, url.searchParams);
          read?.forget?.();
          if (!write && !item && !edit && !meeting && !discussion && club.setupReceipts) {
            await club.setupReceipts.set(setupKey(), { verifiedAt: new Date().toISOString() });
          }
          if (meeting) return redirect('/groups/' + encodeURIComponent(club.group) + (outcome?.readingPlanSaved ? '/club?meeting=plan-saved' : '/club?meeting=saved'));
          if (edit) return redirect('/groups/' + encodeURIComponent(club.group) + '/lists?list-edit=saved');
          return redirect('/groups/' + encodeURIComponent(club.group) + (discussion ? '?club-space=discussion-ready' : item ? '?club-space=item-approved' : write ? '?club-space=list-ready' : '?club-space=ready'));
        }
      } catch (error) {
        const failed = error?.reason === 'account' ? 'other-account' : error?.reason === 'location' ? 'location' : 'failed';
        if (meeting) return redirect('/groups/' + encodeURIComponent(club.group) + '/club?meeting=' + failed);
        if (edit) return redirect('/groups/' + encodeURIComponent(club.group) + '/lists?list-edit=' + failed);
        return redirect('/groups/' + encodeURIComponent(club.group) + '?club-space=' + failed);
      }
    }
    if (club?.writeThread && request.method === 'POST' && url.pathname === '/browser/discussion') {
      const saved = await current(request);
      if (!saved) return denied();
      const group = url.searchParams.get('group');
      const section = url.searchParams.get('section');
      const action = url.searchParams.get('action');
      if (group !== club.group || !/^[a-zA-Z0-9._-]{1,128}$/.test(section ?? '') || !['post', 'finish'].includes(action)) {
        return new Response(null, { status: 404, headers: defaults });
      }
      try {
        const value = await request.text();
        if (value.length > 25000) return new Response(null, { status: 400, headers: defaults });
        const fields = new URLSearchParams(value);
        const input = { requestId: fields.get('requestId'), text: fields.get('text'),
          parent: fields.get('parent') || undefined, spoiler: fields.get('spoiler') === 'on' };
        const intent = { kind: 'discussion', group, section, action, input };
        const gated = await gateSpaceWrite(saved, intent);
        if (gated) return gated;
        return redirect(await runSpaceWrite(saved, intent));
      } catch (error) {
        const status = [400, 403, 404, 409].includes(error.status) ? error.status : error.name === 'ZodError' ? 400 : 502;
        return new Response(null, { status, headers: defaults });
      }
    }
    if (club?.suggestions && request.method === 'POST' && url.pathname === '/browser/suggestions') {
      const saved = await current(request);
      if (!saved) return denied();
      const group = url.searchParams.get('group');
      const action = url.searchParams.get('action');
      if (group !== club.group || !['suggest', 'withdraw'].includes(action)) return new Response(null, { status: 404, headers: defaults });
      try {
        const value = await request.text();
        if (value.length > 8000) return new Response(null, { status: 400, headers: defaults });
        const fields = new URLSearchParams(value);
        let input;
        if (action === 'withdraw') input = { ref: fields.get('ref') };
        else {
          const kind = fields.get('kind');
          const hiveId = fields.get('hiveId');
          const source = kind === 'link' ? { kind, url: fields.get('url'), title: fields.get('title') }
            : { kind, uri: hiveId ? catalogBookUri(hiveId) : fields.get('uri') };
          input = { source, note: fields.get('note') || undefined, requestId: fields.get('requestId') };
        }
        const intent = { kind: 'suggestion', group, action, fields: input };
        const gated = await gateSpaceWrite(saved, intent);
        if (gated) return gated;
        return redirect(await runSpaceWrite(saved, intent));
      } catch (error) {
        const status = [400, 403, 404, 409].includes(error.status) ? error.status : error.name === 'ZodError' ? 400 : 502;
        return new Response(null, { status, headers: defaults });
      }
    }
    if (directory?.join && request.method === 'POST' && url.pathname === '/browser/group-join') {
      const saved = await current(request);
      if (!saved) return denied();
      if (!await directory.canJoin(saved.actor)) return new Response(null, { status: 403, headers: defaults });
      const body = await request.text();
      if (body.length > 1024) return new Response(null, { status: 400, headers: defaults });
      const fields = new URLSearchParams(body);
      const group = fields.get('group');
      const policy = fields.get('policy');
      if (!['open', 'approval'].includes(policy)) return new Response(null, { status: 400, headers: defaults });
      try {
        const result = await directory.join(saved.actor, group, policy);
        return redirect(result.status === 'admitted' ? '/groups/' + encodeURIComponent(group) : '/groups?join=requested');
      } catch {
        return redirect('/groups?join=failed');
      }
    }
    if (directory?.suggest && request.method === 'GET' && url.pathname === '/browser/group-suggest') {
      const saved = await current(request);
      if (!saved) return denied();
      const query = (url.searchParams.get('q') ?? '').trim();
      const groups = query.length >= 2 && query.length <= 100 ? (await directory.suggest(query)).groups.slice(0, 6) : [];
      return Response.json({ groups }, { headers: { ...defaults, 'cache-control': 'no-store' } });
    }
    if (read && request.method === 'GET' && url.pathname === '/browser/read') {
      const saved = await current(request);
      if (!saved) return denied();
      try {
        const group = url.searchParams.get('group');
        const view = url.searchParams.get('view');
        // Which steward controls to show. It's a Group Host round trip, so it starts alongside
        // the page read and may be briefly cached; approvals recheck the role live.
        let stewardRead;
        const isSteward = () => (stewardRead ??= (club.showStewardTools ?? club.isSteward)(saved.actor).catch(() => false));
        if (club && (view === 'groups' || group === club.group)) isSteward();
        if (view === 'club-lists' && (!club?.readLists || group !== club.group)) {
          return new Response(null, { status: 404, headers: defaults });
        }
        if (view === 'club-suggestions') {
          if (!club?.suggestions || group !== club.group) return new Response(null, { status: 404, headers: defaults });
          const result = await read(saved, 'group', group);
          const suggestions = await (await club.suggestions(saved.actor)).list(group);
          // Stewards promote book picks into the group-owned list with the existing list-edit approval.
          const canPromote = !!club.edit && await isSteward();
          return Response.json({ viewer: result.viewer, group: result.group, ...suggestions, canPromote,
            ...await spaceWriteFlags(saved.actor, group, ['suggest', 'withdraw']) }, { headers: defaults });
        }
        if (view === 'club-thread' && (!club?.readThread || group !== club.group)) {
          return new Response(null, { status: 404, headers: defaults });
        }
        const result = await read(saved, ['club-lists', 'club-thread', 'group-hub'].includes(view) ? 'group' : view, group,
          view === 'club-thread' ? { section: url.searchParams.get('section') } : undefined);
        if (view === 'club-thread') {
          const thread = await club.readThread(saved.actor, group, url.searchParams.get('section'), result.group,
            { reveal: url.searchParams.get('spoilers') === 'show' });
          const response = Response.json({ viewer: result.viewer, group: result.group, thread,
            ...await spaceWriteFlags(saved.actor, group, ['response', 'progress']) }, { headers: defaults });
          // Only the issuer ingress reads this header; it validates, logs and strips it.
          if (thread[discussionDiagnostic]) response.headers.set(diagnosticHeader, JSON.stringify(thread[discussionDiagnostic]));
          return response;
        }
        // Home offers mark-read on the same condition as the club thread page.
        if (view === 'home' && club?.spaceWrite && result.group?.club && result.group.id === club.group) {
          Object.assign(result, await spaceWriteFlags(saved.actor, club.group, ['progress']));
        }
        if (view === 'club-lists') {
          const lists = await club.readLists(saved.actor, group);
          const canEdit = !!club.edit && await isSteward();
          if (canEdit) for (const list of lists.lists) {
            if (list.id !== rehearsalList) continue;
            list.canApproveEdit = true;
            list.canApproveRename = club.edit.canRename === true;
          }
          return Response.json({ ...result, groupLists: lists }, { headers: defaults });
        }
        if (['group', 'group-hub'].includes(view) && club?.readThread && group === club.group && result.group?.club) {
          result.group.hasDiscussion = true;
        }
        if (['group', 'group-hub'].includes(view) && club?.readLists && group === club.group) result.hasClubLists = true;
        if (['group', 'group-hub'].includes(view) && club?.suggestions && group === club.group) result.hasSuggestions = true;
        if (view === 'group-hub' && result.hasClubLists) {
          try {
            const { lists, canManage } = await club.readLists(saved.actor, group);
            // Same gate as the Lists page: only the steward's rehearsal list has an add form there.
            const canEdit = !!club.edit && await isSteward();
            result.listSummaries = lists.map(({ id, name, entries, policy }) => ({
              id, name, count: entries.length, policy, ...(canEdit && id === rehearsalList && { canAddLink: true }),
            }));
            if (canManage === true) result.canManageLists = true;
          } catch {
            // The direct lists page handles its own authorization and recovery.
          }
        }
        if (view === 'group-hub' && result.hasSuggestions) Object.assign(result, await spaceWriteFlags(saved.actor, group, ['suggest']));
        if (view === 'group-hub' && result.hasSuggestions) {
          // The suggestions page's own member read; any failure just omits the preview.
          try {
            const { suggestions } = await (await club.suggestions(saved.actor)).list(group);
            result.suggestionPreview = suggestions.slice(0, 3).map(row => ({
              title: row.book?.title ?? (row.item?.kind === 'link' ? row.item.title : 'BookHive book'),
              ...(row.book?.hiveId && { hiveId: row.book.hiveId }) }));
          } catch {
            // The full suggestions page reports its own errors.
          }
        }
        if (view === 'groups' && directory) {
          const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
          try {
            const cursor = (url.searchParams.get('cursor') ?? '').slice(0, 1000) || undefined;
            const clubs = url.searchParams.get('clubs') === '1';
            const discovered = await directory.discover({ query, cursor, clubs });
            const joined = new Set(result.groups?.map(group => group.id));
            const canJoin = directory.canJoin ? await directory.canJoin(saved.actor) : false;
            result.directory = { ...discovered, query, clubs,
              groups: discovered.groups.map(group => joined.has(group.id) ? { ...group, joined: true } : group),
              canJoin, joinNeedsConsent: !!directory.canJoin && !canJoin };
          } catch {
            result.directory = { groups: [], query, clubs: url.searchParams.get('clubs') === '1', incomplete: true };
          }
        }
        const steward = !!club && (view === 'groups' || group === club.group) && await isSteward();
        if (view === 'groups' && steward) {
          const setupGroup = result.groups?.find(candidate => candidate.id === club.group);
          if (setupGroup) result.setupGroup = setupGroup;
        }
        const canSetUpSpace = steward && group === club.group;
        if (view === 'group' && canSetUpSpace && club.meeting) {
          result.canScheduleFirstMeeting = true;
          result.canSetReadingPlan = club.schedule && !result.group?.club;
          if (result.canSetReadingPlan) {
            try {
              const { shelves } = await read(saved, 'shelves');
              const books = [...shelves.statuses, ...shelves.shelves.flatMap(shelf => shelf.books)];
              result.bookChoices = [...new Map(books.map(book => [book.uri, {
                uri: book.uri, title: book.value.title, authors: book.value.authors,
              }])).values()].slice(0, 250);
            } catch {
              // The organizer can still paste a BookHive record link.
            }
          }
        }
        if (view === 'group-hub' && canSetUpSpace && club.meeting) result.canScheduleReading = true;
        const setupReceipt = canSetUpSpace ? await club.setupReceipts?.get(setupKey()) : undefined;
        if (setupReceipt?.verifiedAt) result.clubSpaceVerifiedAt = setupReceipt.verifiedAt;
        if (canSetUpSpace && ['group', 'group-hub'].includes(view)) {
          // Club records can only exist once the schedule Space does.
          result.clubSpaces = { schedule: !!setupReceipt?.verifiedAt || !!result.group?.club,
            ...(club.discussion && { discussion: await club.discussionExists?.(saved.actor) }) };
        }
        return Response.json({ ...result, ...(canSetUpSpace && { canSetUpSpace, ...(club.schedule && { scheduleSpace: true }), ...(club.discussion && { canSetUpDiscussion: true }), ...(club.rehearsal && { rehearsalSpace: true, ...(club.write && !club.schedule && { canSeedRehearsal: true }), ...(club.item && { canApproveItem: true }) }) }) }, { headers: defaults });
      } catch (error) {
        return new Response(null, { status: [403, 404].includes(error.status) ? error.status : 502, headers: defaults });
      }
    }
    if (request.method === 'POST' && url.pathname === '/browser/logout') {
      const id = cookie(request, sessionName);
      if (id) {
        const saved = await sessions.take(hash(id));
        if (saved) {
          try { await client.revoke(saved.actor); } catch {}
          try { await spaceWrite?.clientFor({ actor: saved.actor, attempt: 'service' }).revoke(saved.actor); } catch {}
        }
      }
      return redirect('/', setCookie(sessionName, '', 0), setCookie(attemptName, '', 0));
    }
    return new Response(null, { status: 404, headers: defaults });
  };
}
