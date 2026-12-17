import { rehearsalListEdit } from './rehearsal-list-editor.mjs';
import { scopeList } from './scope-list.mjs';
import { rehearsalList } from './club-space-rehearsal.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { catalogBookUri } from './book-cover.mjs';
import { addToShelf, canWriteShelf, shelfIntent } from './book-shelf.mjs';

const sessionName = '__Host-collective-browser';
const attemptName = '__Host-collective-browser-attempt';
const consentName = '__Host-collective-shelf-consent';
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

export function browserSessions({ origin, attempts, sessions, resolveAccountId, clientFor, client, scope = 'atproto', read, club, directory, shelf }) {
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
        const result = await read(saved, 'group', group);
        await club.writeThread({ actor: saved.actor, group, section, agenda: result.group, input, finish: action === 'finish' });
        return redirect('/groups/' + encodeURIComponent(group) + '/sections/' + encodeURIComponent(section));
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
        const service = await club.suggestions(saved.actor);
        if (action === 'withdraw') await service.withdraw(group, fields.get('ref'));
        else {
          const kind = fields.get('kind');
          const hiveId = fields.get('hiveId');
          const source = kind === 'link' ? { kind, url: fields.get('url'), title: fields.get('title') }
            : { kind, uri: hiveId ? catalogBookUri(hiveId) : fields.get('uri') };
          await service.suggest(group, { source, note: fields.get('note') || undefined, requestId: fields.get('requestId') });
        }
        return redirect('/groups/' + encodeURIComponent(group) + '/suggestions?suggestion=' + (action === 'withdraw' ? 'withdrawn' : 'saved'));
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
          return Response.json({ viewer: result.viewer, group: result.group, ...suggestions, canPromote }, { headers: defaults });
        }
        if (view === 'club-thread' && (!club?.readThread || group !== club.group)) {
          return new Response(null, { status: 404, headers: defaults });
        }
        const result = await read(saved, ['club-lists', 'club-thread', 'group-hub'].includes(view) ? 'group' : view, group);
        if (view === 'club-thread') {
          const thread = await club.readThread(saved.actor, group, url.searchParams.get('section'), result.group);
          const canWrite = club.canWriteThread ? await club.canWriteThread(saved.actor, group).catch(() => false) : false;
          return Response.json({ viewer: result.viewer, group: result.group, thread, canWrite }, { headers: defaults });
        }
        // Home offers mark-read on the same condition as the club thread page.
        if (view === 'home' && club?.canWriteThread && result.group?.id === club.group && result.group.club) {
          result.canWrite = await club.canWriteThread(saved.actor, club.group).catch(() => false);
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
            const { lists } = await club.readLists(saved.actor, group);
            result.listSummaries = lists.map(({ id, name, entries, policy }) => ({
              id, name, count: entries.length, policy,
            }));
          } catch {
            // The direct lists page handles its own authorization and recovery.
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
        }
      }
      return redirect('/', setCookie(sessionName, '', 0), setCookie(attemptName, '', 0));
    }
    return new Response(null, { status: 404, headers: defaults });
  };
}
