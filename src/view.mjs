import { bookHiveUrl } from './bookhive.mjs';
import { coverUrl } from './book-cover.mjs';
import { avatarUrl } from './avatar.mjs';

// An avatar image over the initials; if it's missing, the initials show through.
const face = did => avatarUrl(did) ? `<img src="${h(avatarUrl(did))}" alt="" loading="lazy">` : '';
import { readLocation } from './club-meeting.mjs';

export const h = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const path = (value) => encodeURIComponent(value);
export const groupLink = (id) => `/groups/${path(id)}`;
const bookLink = (id) => `/books/${path(id)}`;
const bookTarget = (book) => bookHiveUrl(book.value.hiveId) ?? book.href ?? bookLink(book.id);
const threadLink = (group, section) => `${groupLink(group)}/sections/${path(section)}`;
const label = (status) => ({ reading: 'Reading', wantToRead: 'Want to read', finished: 'Finished', abandoned: 'Abandoned' })[status?.split('#').at(-1)] ?? 'On shelf';
// Where a meetup happens, as HTML. Older meetups have no location.
export function meetupWhere(meeting) {
  const location = readLocation(meeting);
  if (!location) return '';
  return location.kind === 'online'
    ? `<span class="meetup-where">Online · <a href="${h(location.url)}" rel="noopener noreferrer" target="_blank">Join link</a></span>`
    : `<span class="meetup-where">In person · ${h(location.place)}</span>`;
}

export function locationFields() {
  return `<fieldset class="meetup-location"><legend>Where</legend>
<label><input type="radio" name="locationKind" value="online" required> Online</label>
<label><input type="radio" name="locationKind" value="in-person" required> In person</label>
<label>Meeting link (https) <input name="meetingUrl" type="url" maxlength="500" pattern="https://.*" placeholder="https://"></label>
<label>Address or place name <input name="place" maxlength="300"></label></fieldset>`;
}

const date = (value) => value && new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Los_Angeles' }).format(new Date(value)) + ' Pacific';
const short = (title) => title.startsWith('An Introduction to Quantum') ? 'Quantum Computing' : title;

function cover(title, author, hiveId) {
  const image = coverUrl(hiveId);
  return `<div class="cover" aria-hidden="true"><span>Collective</span><div class="orbit"></div><strong>${h(short(title))}</strong><small>${h(author)}</small>${image ? `<img src="${h(image)}" alt="" loading="lazy">` : ''}</div>`;
}
function card(book) {
  return `<a class="row" href="${h(bookTarget(book))}"><span class="spine"></span><div><strong>${h(book.value.title)}</strong>
<p>${h(book.value.authors)} · ${h(label(book.value.status))}</p></div></a>`;
}
const field = (name, value) => `<input type="hidden" name="${name}" value="${h(value)}">`;
const pill = (text, href) => `<a class="button" href="${h(href)}">${h(text)}</a>`;

function wordmark() {
  return '<a class="wordmark" href="/"><img class="mark" src="/icon-192.png" width="38" height="38" alt=""> Collective</a>';
}

// Plain <details> disclosure without scripts; account-menu.js adds menu roles only when it binds the keys.
function accountMenu(viewer, current, { signOut = '/browser/logout', mcpUrl, demo } = {}) {
  return `<details class="account-menu"><summary class="account" aria-label="Account menu" aria-controls="account-menu-items"${current === '/profile' ? ' data-current="page"' : ''}><span class="avatar" aria-hidden="true">${h(viewer.name.slice(0, 1).toUpperCase())}${face(viewer.id)}</span><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg></summary>
<div class="account-menu-items" id="account-menu-items">
<a data-menu-item href="/profile"${current === '/profile' ? ' aria-current="page"' : ''}>Profile</a>
<a data-menu-item href="/connect" data-connect-agent>Connect your agent</a>
<form method="post" action="${h(signOut)}"><button data-menu-item>${demo ? 'Switch reader' : 'Sign out'}</button></form></div></details>
${mcpUrl ? `<dialog class="connect-dialog" id="connect-agent" aria-labelledby="connect-agent-title">${connectAgent(mcpUrl, 'connect-agent-title')}
<form method="dialog"><button class="quiet">Close</button></form></dialog>` : ''}`;
}

export function layout(title, body, viewer, current, { standalone = false, account } = {}) {
  const nav = [['/', 'Home'], ['/groups', 'Groups'], ['/shelves', 'Shelves']].map(([href, text]) =>
    `<a href="${href}"${current === href ? ' aria-current="page"' : ''}>${text}</a>`).join('');
  const header = `<header class="site"><div class="bar">${wordmark()}
${viewer ? `<nav aria-label="Main navigation">${nav}</nav>${accountMenu(viewer, current, account)}` : ''}</div></header>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)} · Collective</title>
${title === 'Sign in' ? `<meta name="description" content="Read together with your book club. See what to read next and when it is due.">
<meta property="og:type" content="website">
<meta property="og:title" content="Collective">
<meta property="og:description" content="Read together with your book club. See what to read next and when it is due.">
<meta property="og:image" content="https://collectivesocial.app/icon-192.png">
<meta property="og:image:alt" content="Collective icon">
<meta name="twitter:card" content="summary">` : ''}
<link rel="stylesheet" href="/style.css">
<link rel="icon" href="/favicon.ico"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"></head>
<body>${standalone ? '' : header}<main${standalone ? ' class="sign-in"' : ''}>${body}</main>${viewer && !standalone ? '<script src="/account-menu.js" defer></script>' : ''}</body></html>`;
}

export function welcome(demo) {
  return `<div class="welcome"><div><h1>Read together,<br> at your own pace.</h1>
<p>Find your people, see what they’re reading, and make time to talk about books.</p></div>
<section class="panel"><h2>Sign in to Collective</h2>${demo
    ? `<p>Choose a fictional reader for the local preview.</p><form method="post" action="/demo">
<label for="reader">Reader</label><select required id="reader" name="reader"><option value="maya">Maya Chen</option><option value="theo">Theo Rivera</option><option value="priya">Priya Patel</option></select>
<button>Open preview</button></form>`
    : '<p>Group sign-in will be available when the Atmosphere Groups service is connected.</p>'}</section></div>`;
}

const signInErrors = {
  account: 'We could not find that account, or your server signed in a different one. Check the handle and try again.',
  expired: 'This sign-in timed out or was opened in a different browser. Start again from this page, in the same browser.',
  denied: 'Sign-in was cancelled on your server. Start again and approve to continue.',
  permissions: 'Your server did not grant all the permissions Collective needs. Start again and approve every permission.',
  start: 'We could not reach your account server. Try again in a minute.',
  callback: 'Your server approved the sign-in, but Collective could not finish it. Try again; if it keeps happening, tell the steward.',
  request: 'That sign-in request was not valid. Try again.',
};

export function signInView({ failed = false, reason, agents = '' } = {}) {
  return `<section class="sign-in-brand" aria-label="About Collective">
${wordmark()}
<div class="sign-in-books" aria-hidden="true"><span></span><span></span>
<img src="/sign-in-hitchhikers.webp" width="312" height="500" alt=""><span></span><span></span></div>
<div class="sign-in-intro"><p class="sign-in-tagline">Read together, at your own pace.</p>
<p>See what your club is reading this week, when it’s due, and what everyone else has on their nightstand.</p></div>
</section>
<section class="sign-in-content" aria-labelledby="sign-in-title"><div class="sign-in-card">
<h1 id="sign-in-title">Sign in to Collective</h1>
<p>Use your Atmosphere handle. It’s the same one you use on Bluesky and other atproto apps.</p>
${failed ? '<p class="sign-in-error" role="alert">Sign-in could not be completed. ' + (Object.hasOwn(signInErrors, reason) ? signInErrors[reason] : 'Please try again.') + '</p>' : ''}
<form method="post" action="/browser/login">
<label for="account">Atmosphere handle</label>
<div class="sign-in-input"><span aria-hidden="true">@</span><input id="account" name="account" required autocapitalize="none" spellcheck="false" aria-describedby="account-hint">
<ul id="account-suggestions" class="sign-in-suggestions" role="listbox" aria-label="Matching accounts" hidden></ul></div>
<p id="account-status" class="visually-hidden" role="status" aria-live="polite"></p>
<p class="sign-in-hint" id="account-hint">Like alice.bsky.social or your own domain</p>
<button>Continue <span aria-hidden="true">→</span></button></form>
<div class="sign-in-privacy"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
<p>You’ll approve access on your account’s own sign-in page. Collective never sees your password.</p></div>
<p class="sign-in-signup">New to the Atmosphere? <a href="https://bsky.app">Create a Bluesky account</a></p>
</div>${agents}</section>
<footer class="app-links">
<a href="https://brittanyellich.com/">Brittany Ellich</a>
<a href="https://agentapps.at/">Agent Apps</a>
<a href="https://atproto.com/">AT Protocol</a>
<a href="https://github.com/brittanyellich/collective-social">Source code</a>
<a href="https://agentapps.at/apps/collective.md">For agents</a>
</footer>
<script src="/sign-in.js" defer></script>`;
}

const tones = 4;
const tone = value => [...String(value ?? '')].reduce((sum, character) => sum + character.codePointAt(0), 0) % tones;
// A colored block with the title, with the BookHive cover laid over it when there is one.
function homeCover(className, title, hiveId, caption = '') {
  const image = coverUrl(hiveId);
  return `<div class="${className} tone-${tone(title)}" aria-hidden="true"><strong>${h(short(title))}</strong>${caption ? `<small>${h(caption)}</small>` : ''}${image ? `<img src="${h(image)}" alt="" loading="lazy">` : ''}</div>`;
}
const future = meeting => Date.parse(meeting?.startsAt) >= Date.now();
export function nextMeetup(club) {
  const upcoming = (club?.meetings ?? []).map(({ meeting }) => meeting).filter(future)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return upcoming[0] ?? (future(club?.meeting) ? club.meeting : undefined);
}
// The due date comes only from the upcoming meetup scheduled for the current section.
export function sectionDue(club) {
  const entry = club?.meetings
    ? club.meetings.find(item => item.section?.id === club.current && (!club.eventKey || item.eventKey === club.eventKey))
    : club?.meeting && { meeting: club.meeting };
  return future(entry?.meeting) ? entry.meeting.startsAt : undefined;
}
const clubLink = group => groupLink(group.id) + (group.id.startsWith('did:') ? '/club' : '');

function clubCard(group, canWrite) {
  const club = group.club;
  const book = group.list?.find(item => item.id === club.book);
  const section = club.sections?.find(({ id }) => id === club.current);
  const due = sectionDue(club);
  const facts = [section && ['This section', [section.name, section.range].filter(Boolean).join(' · ')], due && ['Due', date(due)]].filter(Boolean);
  const completion = club.completion;
  return `<section class="home-club" aria-labelledby="home-club-title">
${book ? homeCover('home-club-cover', book.value.title, book.value.hiveId, 'Book club pick') : ''}
<div class="home-club-body"><p class="home-club-eyebrow"><span aria-hidden="true"></span>${h(group.name)}${book ? ' · reading now' : ''}</p>
<h2 id="home-club-title">${h(book?.value.title ?? section?.name ?? group.name)}</h2>
${facts.length ? `<div class="home-club-facts">${facts.map(([name, value]) => `<div><p>${h(name)}</p><p>${h(value)}</p></div>`).join('')}</div>` : ''}
<div class="home-club-actions">${section && canWrite && !completion?.viewerFinished
    ? `<form method="post" action="${threadLink(group.id, section.id)}/finish"><button>Mark section read</button></form>` : ''}
${completion?.viewerFinished ? '<p class="home-club-done">You finished this section.</p>' : ''}
<a class="home-club-open" href="${h(clubLink(group))}">Open group</a></div></div></section>`;
}

function readingCard(item) {
  const { title, hiveId } = item.book.value;
  return `<article class="home-read"><a href="${h(bookTarget(item.book))}">${homeCover('home-read-cover', title, hiveId)}<h3>${h(title)}</h3></a>
<div class="home-read-by"><span class="avatar" aria-hidden="true">${h(Array.from(item.name ?? '?')[0]?.toUpperCase())}${face(item.did)}</span>
<p><strong>${h(item.name)}</strong>${item.handle && item.handle !== item.name ? ` <span class="home-read-handle">@${h(item.handle)}</span>` : ''}${item.group ? `<br>${h(item.group)}` : ''}</p></div></article>`;
}

export const homeLimit = 6;

// reading: { source: 'follows' | 'members', items }. profile: public Bluesky profile, if it loaded.
export function home(viewer, groups, first, { profile, reading = { items: [] }, shelf = [], all = false, canWrite = false } = {}) {
  const handle = profile?.handle || (viewer.name !== viewer.id ? viewer.name : '');
  const name = profile?.displayName || handle || viewer.name;
  const club = first?.club ? first : undefined;
  const meetup = nextMeetup(club?.club);
  const items = all ? reading.items.slice(0, 24) : reading.items.slice(0, homeLimit);
  const heading = reading.source === 'follows' ? 'What people you follow are reading' : 'What members are reading';
  const spines = shelf.slice(0, 5);
  return `<div class="home"><div class="home-welcome"><div>${handle ? `<p>${h(handle)}</p>` : ''}<h1>Welcome back, ${h(name)}</h1></div>
${meetup ? `<p>Next meetup: <strong><time datetime="${h(meetup.startsAt)}">${h(date(meetup.startsAt))}</time></strong></p>` : ''}</div>
<div class="home-grid"><div class="home-main">
${club ? clubCard(club, canWrite) : groups.length ? '' : `<section class="home-empty"><h2>Find your book club</h2><p>Join a group to see its current book, this week’s section and the next meetup here.</p>${pill('Discover clubs', '/groups')}</section>`}
<section class="home-reading" aria-labelledby="home-reading-title"><div class="home-section-head"><h2 id="home-reading-title">${heading}</h2>
${!all && reading.items.length > homeLimit ? '<a href="/?reading=all">See all</a>' : ''}</div>
${items.length ? `<div class="home-reads">${items.map(readingCard).join('')}</div>`
    : '<p>Nothing to show yet. When people you follow mark a book as reading on BookHive, it shows up here.</p>'}</section></div>
<aside class="home-aside"><section class="home-groups" aria-labelledby="home-groups-title"><h2 id="home-groups-title">Your groups</h2>
${groups.length ? groups.map(group => {
    const detail = group.id === club?.id && meetup ? 'Next meetup ' + date(meetup.startsAt) : group.description;
    return `<a class="home-group" href="${groupLink(group.id)}"><span class="group-icon" aria-hidden="true">${h(group.initials)}${face(group.id)}</span>
<span><strong>${h(group.name)}</strong>${detail ? `<small>${h(detail)}</small>` : ''}</span></a>`;
  }).join('') : '<p>You haven’t joined a group yet.</p>'}
<a href="/groups">View all groups</a></section>
<section class="home-shelves" aria-labelledby="home-shelves-title"><h2 id="home-shelves-title">Your shelves</h2>
${spines.length ? `<div class="home-shelf">${spines.map(book => `<a class="tone-${tone(book.value.title)}" href="${h(bookTarget(book))}" title="${h(book.value.title)}"><span class="visually-hidden">${h(book.value.title)}</span></a>`).join('')}</div>
<p>Pick up where you left off.</p>` : '<p>Books you mark as reading on BookHive show up here.</p>'}
<a class="home-shelves-open" href="/shelves">Open shelves</a></section></aside></div></div>`;
}

const groupName = group => group.name || group.handle || group.id;
const memberCount = count => Number.isSafeInteger(count) && count >= 0 ? `${count} ${count === 1 ? 'member' : 'members'}` : '';
const chevron = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>';
const initialsOf = name => String(name ?? '?').trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] ?? '').join('').toUpperCase() || '?';

function discoveredCard(group, directory) {
  const name = groupName(group);
  const verb = group.joinPolicy === 'open' ? 'Join' : 'Request to join';
  const action = group.joined
    ? `<span class="group-admission" data-policy="joined">Joined</span><a class="group-card-open" href="${groupLink(group.id)}">Open ${h(name)}</a>`
    : directory.canJoin ? `<form method="post" action="/browser/group-join">${field('group', group.id)}${field('policy', group.joinPolicy)}
<button class="group-join" aria-label="${verb} ${h(name)}">${verb}</button></form>` : '';
  return `<article class="discovered-group"><div class="discovered-group-head"><span class="group-icon tone-${tone(group.id)}" aria-hidden="true">${h(initialsOf(name))}${face(group.id)}</span>
<div><h3>${h(name)}</h3>${memberCount(group.memberCount) ? `<p class="discovered-group-count">${memberCount(group.memberCount)}</p>` : ''}${group.handle && group.handle !== name ? `<p>@${h(group.handle)}</p>` : ''}</div></div>
<div class="discovered-group-foot"><div class="discovered-group-tags">${group.clubs > 0 ? `<span class="group-tag">${group.clubs} book club${group.clubs === 1 ? '' : 's'} on Collective</span>` : ''}
${group.joined ? '' : `<span class="group-admission" data-policy="${h(group.joinPolicy)}">${group.joinPolicy === 'open' ? 'Open' : 'Approval required'}</span>`}</div>
${action}</div></article>`;
}

export function groupsView(groups, { setupGroup, directory, join } = {}) {
  const setup = setupGroup ? `<section class="panel"><h2>Set up a book club</h2>
<p>Choose your Atmosphere Group to set up its private club Space.</p>
${pill(setupGroup.name, groupLink(setupGroup.id) + '#club-space')}</section>` : '';
  const notice = join === 'requested' ? '<p role="status">Join request submitted.</p>' :
    join === 'failed' ? '<p role="alert">The Group Host could not complete the join request.</p>' : '';
  const params = extra => h(new URLSearchParams({ ...(directory.query && { q: directory.query }), ...(directory.clubs && { clubs: '1' }), ...extra }));
  const empty = directory && (directory.incomplete || directory.cursor ? ''
    : directory.clubs ? `<p class="group-empty">No groups with a book club on Collective${directory.query ? ' match this search' : ''}.</p>`
    : `<p class="group-empty">${directory.query ? 'No public groups match this search.' : 'No public clubs found.'}</p>`);
  const discover = directory ? `<section class="group-discovery" aria-labelledby="group-discovery-title">
<div class="group-directory-heading"><div><h2 id="group-discovery-title">Discover groups</h2><p>Find people reading what you’re reading.</p></div><form action="/groups" method="get">
<label for="group-search" class="visually-hidden">Search groups</label><div class="group-search-input"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="group-search" name="q" placeholder="Name or handle" maxlength="100" value="${h(directory.query)}" aria-describedby="group-search-status">
<ul id="group-search-suggestions" class="group-suggestions" role="listbox" aria-label="Group suggestions" hidden></ul></div><button>Search</button>
<p id="group-search-status" class="visually-hidden" role="status" aria-live="polite"></p>
<label class="group-club-filter"><input type="checkbox" name="clubs" value="1" aria-describedby="group-club-filter-note"${directory.clubs ? ' checked' : ''}> Has book clubs</label>
<p id="group-club-filter-note">Book club counts and this filter cover clubs set up on Collective.</p></form></div>
${notice}
${directory.incomplete ? `<p class="group-partial" role="status"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.01"/></svg><span>Some groups could not be loaded.</span> <a href="/groups${directory.query || directory.clubs ? '?' + params({}) : ''}">Try again</a></p>` : ''}
${directory.joinNeedsConsent && directory.groups.length ? '<p>Sign out and sign back in to approve joining groups.</p>' : ''}
${directory.groups.length ? `<div class="discovered-groups">${directory.groups.map(group => discoveredCard(group, directory)).join('')}</div>` : empty}
${directory.cursor ? `<a class="group-more" rel="next" href="/groups?${params({ cursor: directory.cursor })}">Load more groups</a>` : ''}</section>` : '';
  return `<div class="stack groups-index"><div class="groups-intro"><h1>Groups</h1><p>Book clubs and reading groups on Atmosphere Groups. Your memberships live in your account.</p></div>
${setup}<section class="my-groups" aria-labelledby="my-groups-title"><h2 id="my-groups-title">My groups</h2>${groups.length ? `<div class="my-group-cards">${groups.map((group) => {
    const count = memberCount(group.memberCount);
    return `<a class="my-group" href="${groupLink(group.id)}"><span class="group-icon" aria-hidden="true">${h(group.initials)}${face(group.id)}</span>
<span class="my-group-body"><strong>${h(group.name)}</strong>${group.description ? `<small>${h(group.description)}</small>` : ''}${count || group.knownClub ? `<span class="my-group-meta">${count ? `<span>${count}</span>` : ''}${group.knownClub ? '<span class="group-tag">Book club</span>' : ''}</span>` : ''}</span>${chevron}</a>`;
  }).join('')}</div>` : '<p>You haven’t joined a group yet.</p>'}</section>${discover}</div>`;
}

const listContribution = policy => policy.kind === 'anyMember' ? 'Any member can add'
  : policy.kind === 'selectedRoles' ? 'Can add: ' + policy.roles.join(', ')
  : 'Can add: selected members';

export function groupHubView(group, { origin, setup = '', hasLists = false, lists = [], hasSuggestions = false, suggestions = [], actions = {} } = {}) {
  const base = groupLink(group.id);
  const club = group.club;
  const section = club?.sections.find(item => item.id === club.current);
  const book = group.list.find(item => item.id === club?.book);
  const next = (club?.meetings ?? (club?.meeting ? [{ meeting: club.meeting, section }] : []))
    .filter(({ meeting }) => Date.parse(meeting?.startsAt) >= Date.now())
    .sort((a, b) => Date.parse(a.meeting.startsAt) - Date.parse(b.meeting.startsAt))[0];
  // Faces only from members whose reading we were authorized to read.
  const faces = [...new Map(group.reading.filter(item => item.memberDid).map(item => [item.memberDid, item])).values()].slice(0, 5);
  const count = memberCount(group.memberCount);
  const reading = group.reading.slice(0, 4);
  return `<div class="stack group-hub"><a class="group-back" href="/groups"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m15 6-6 6 6 6"/></svg>All groups</a>
<header class="group-hub-banner">
<span class="group-icon" aria-hidden="true">${h(group.initials)}${face(group.id)}</span>
<div class="group-hub-title"><h1>${h(group.name)}</h1><div class="group-hub-meta">${faces.length ? `<span class="group-faces" aria-hidden="true">${faces.map(item => `<span class="avatar">${h(Array.from(item.member ?? '?')[0]?.toUpperCase())}${face(item.memberDid)}</span>`).join('')}</span>` : ''}
${count ? `<span>${count}</span>` : ''}<span class="group-member-chip">You're a member</span></div>${group.description ? `<p>${h(group.description)}</p>` : ''}</div>
<details class="group-hub-share"><summary><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>Share</summary>
<label>Group link <input readonly value="${h(origin + base)}"></label>
</details></header>
${setup}
<div class="group-hub-grid"><div class="group-hub-main">
<section class="group-hub-club" aria-labelledby="group-hub-club-title"><h2 id="group-hub-club-title">Book club</h2>
<div class="group-hub-book">${book ? homeCover('group-hub-cover', book.value.title, book.value.hiveId) : '<span class="group-hub-cover empty" aria-hidden="true"></span>'}
<div class="group-hub-book-body">${book && section ? `<p class="eyebrow">Reading now</p><h3>${h(book.value.title)}</h3>
<p>${[section.name, section.range].filter(Boolean).map(h).join(' · ')}</p>` : '<p>No reading assignment is scheduled yet.</p>'}
${club ? next ? `<div class="group-hub-meetup"><p class="eyebrow">Next meetup</p>
<strong>${h(next.meeting.name)}</strong><time datetime="${h(next.meeting.startsAt)}">${h(date(next.meeting.startsAt))}</time>
${meetupWhere(next.meeting)}
${next.eventKey ? `<a href="${base}/meetups/${path(next.eventKey)}.ics">Add to calendar</a>` : ''}</div>` : '<p class="group-hub-empty">No upcoming meetup yet.</p>' : ''}</div>
<div class="group-hub-book-actions">${section && group.hasDiscussion ? `<a class="button" href="${threadLink(group.id, section.id)}">Open discussion</a>` : ''}
${actions.schedule ? `<a class="${section && group.hasDiscussion ? 'group-hub-secondary' : 'button'}" href="${base}/club?schedule=1#schedule-reading">Schedule a reading</a>` : ''}
${book ? `<a class="group-hub-secondary" href="${base}/club#reading-schedule">Full schedule</a>` : `<a class="${actions.schedule ? 'group-hub-secondary' : 'button'}" href="${base}/club">Open book club</a>`}</div></div></section>
<section class="group-hub-lists" aria-labelledby="group-hub-lists-title"><div class="group-hub-section-head"><h2 id="group-hub-lists-title">Lists</h2>
${actions.newList ? `<a href="${actions.newList === 'settings' ? base + '/settings' : base + '#club-space'}"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>New list</a>` : ''}</div>
${lists.length || hasSuggestions ? `<div class="group-hub-list-grid">${lists.map(list => `<article class="group-hub-list"><div class="group-hub-list-head"><div><h3>${h(list.name)}</h3>
<p>Group Space · ${h(listContribution(list.policy))}</p></div><span class="group-count">${list.count} ${list.count === 1 ? 'item' : 'items'}</span></div>
${list.count ? '' : '<p class="group-hub-empty">This list is empty.</p>'}
<div class="group-hub-list-actions">${list.canAddLink ? `<a class="button" href="${base}/lists#list-${path(list.id)}">Add a book</a>` : ''}<a href="${base}/lists#list-${path(list.id)}">Open list</a></div></article>`).join('')}
${hasSuggestions ? `<article class="group-hub-list"><div class="group-hub-list-head"><div><h3>Book suggestions</h3><p>Ideas for the next book club pick</p></div></div>
${suggestions.length ? `<ul class="group-hub-suggestions" aria-label="Recent suggestions">${suggestions.slice(0, 3).map(row => `<li>${homeCover('group-hub-read-cover', row.title, row.hiveId)}<span>${h(row.title)}</span></li>`).join('')}</ul>` : ''}
<div class="group-hub-list-actions">${actions.suggest ? `<a class="button" href="${base}/suggestions#suggest-query">Suggest a book</a>` : ''}<a href="${base}/suggestions">See suggestions</a></div></article>` : ''}</div>` : ''}
${!lists.length ? hasLists ? pill('Open group lists', base + '/lists') : '<p>No group lists are available.</p>' : ''}
</section></div>
<aside class="group-hub-reading" aria-labelledby="group-hub-reading-title"><h2 id="group-hub-reading-title">What members are reading</h2>
${reading.length ? reading.map(item => `<a class="group-hub-read" href="${h(bookTarget(item.book))}">${homeCover('group-hub-read-cover', item.book.value.title, item.book.value.hiveId)}
<span><strong>${h(item.book.value.title)}</strong><small><span class="avatar" aria-hidden="true">${h(Array.from(item.member ?? '?')[0]?.toUpperCase())}${face(item.memberDid)}</span>${h(item.member)}</small></span></a>`).join('') : '<p>No reading activity to show yet.</p>'}
<a href="${base}/club#member-reading">See member reading</a></aside></div></div>`;
}

export function groupView(group, shelves, { readOnly = false, manage = '', notice = '' } = {}) {
  const club = group.club;
  const book = group.list.find(({ id }) => id === club?.book);
  const chapter = club?.sections.find(({ id }) => id === club.current);
  const canOpenDiscussion = !readOnly || group.hasDiscussion;
  const schedule = group.readingPlan
    ? club.sections.flatMap(section => {
      const meetings = club.meetings.filter(entry => entry.section.id === section.id);
      return meetings.length ? meetings : [{ section }];
    })
    : club?.meetings ?? club?.sections.map(section => ({ section })) ?? [];
  return `<div class="stack club-overview"><header class="club-heading"><div><p class="eyebrow">An Atmosphere group</p><h1>${h(group.name)}</h1>${group.description ? `<p>${h(group.description)}</p>` : ''}</div>
${club?.meeting ? `<p class="club-meetup">Next meetup · ${h(date(club.meeting.startsAt))}${readLocation(club.meeting) ? " · " + meetupWhere(club.meeting) : ""}</p>` : ''}
${readOnly ? '' : pill('Group lists', groupLink(group.id) + '/lists')}</header>
${notice ? `<div class="notice">${notice}</div>` : ''}${manage}
${group.canSchedule && !readOnly ? `<details class="panel"><summary>Schedule the next meetup</summary>
<form method="post" action="${groupLink(group.id)}/meeting">
<label>Book<select name="book">${group.list.map(item => `<option value="${h(item.id)}"${item.id === club?.book ? ' selected' : ''}>${h(item.value.title)}</option>`).join('')}</select></label>
<label>Meeting name<input name="name" required maxlength="100"></label>
<label>Start time with time zone<input name="startsAt" required placeholder="2026-12-11T18:00:00-08:00"></label>
${locationFields()}
<label>Reading section<input name="sectionName" required maxlength="100"></label>
<label>First page<input name="startPage" type="number" min="1"></label>
<label>Last page<input name="endPage" type="number" min="1"></label>
<button>Save meetup</button></form></details>` : ''}
${book ? `<section class="panel club">${cover(book.value.title, book.value.authors, book.value.hiveId)}
<div class="stack"><div><p class="eyebrow">Club book</p><h2>${h(book.value.title)}</h2><p>${h(book.value.authors)}</p></div>
${chapter ? `<p>Current section · ${h(chapter.name)}${chapter.range ? ` · ${h(chapter.range)}` : ''}</p>` : ''}
${club.meeting ? `<div class="meeting"><span>Next meetup</span><strong>${h(club.meeting.name)}</strong><span>${h(date(club.meeting.startsAt))}</span>${meetupWhere(club.meeting)}</div>` : ''}
${club.completion ? `<div class="meeting"><span>Club finished this section</span>
<strong>${h(club.completion.finished)} of ${h(club.completion.total)}</strong>
<progress aria-label="Club section completion" value="${h(club.completion.finished)}" max="${h(club.completion.total)}"></progress>
${club.completion.viewerFinished ? '<span>You finished this section.</span>' : ''}</div>` : ''}
<div class="actions">${pill('View book', bookTarget(book))}</div></div></section>
<section id="reading-schedule"><h2>Reading schedule</h2><div class="club-schedule">${schedule.map(({ section: item, eventKey, meeting }) => {
    const current = eventKey ? eventKey === club.eventKey : item.id === club.current;
    return `<${canOpenDiscussion ? `a href="${threadLink(group.id, item.id)}"` : 'article'} class="club-section"${current ? ' data-current' : ''}>
${current ? '<span class="club-current">Current section</span>' : ''}<h3>${h(item.name)}</h3><p>${[item.range, meeting ? date(meeting.startsAt) : group.readingPlan ? 'Meetup to be scheduled' : ''].filter(Boolean).map(h).join(' · ')}</p></${canOpenDiscussion ? 'a' : 'article'}>`;
  }).join('')}</div></section>` : ''}
<div class="${readOnly ? '' : 'columns'}">${readOnly ? '' : `<section><h2>Group reading list</h2>${group.list.map(card).join('')}
${shelves.statuses.length ? `<form class="panel compact" method="post" action="${groupLink(group.id)}/list">
<label for="choice">Add from your shelf</label><select id="choice" name="book">${shelves.statuses.map((item) => `<option value="${h(item.id)}">${h(item.value.title)}</option>`).join('')}</select><button>Add to list</button></form>` : ''}</section>`}
<section id="member-reading"><h2>What members are reading</h2>${group.reading.length ? `<div class="club-reading">${group.reading.map(({ member, memberDid, book: item, finishedSection }) => `<article class="panel club-reader"><div class="club-reader-member"><span class="avatar">${h(member[0])}${face(memberDid)}</span><strong>${h(member)}</strong>${finishedSection ? '<span aria-label="Finished current section">✓</span>' : ''}</div>
<a class="club-reader-book" href="${h(bookTarget(item))}"><span class="spine" aria-hidden="true">${coverUrl(item.value.hiveId) ? `<img src="${h(coverUrl(item.value.hiveId))}" alt="" loading="lazy">` : ''}</span><div><p class="eyebrow">Reading on BookHive</p><h3>${h(item.value.title)}</h3><p>${h(item.value.authors)}</p></div></a></article>`).join('')}</div>` : '<p>No reading activity to show yet.</p>'}</section></div>
${chapter && canOpenDiscussion ? `<section class="club-discussion"><div><h2>Discussion</h2><p>${h(chapter.name)}</p></div>${pill('Open discussion', threadLink(group.id, chapter.id))}</section>` : ''}</div>`;
}
export function groupListsView(group, data, { readOnly = false, editStatus } = {}) {
  const base = groupLink(group.id) + '/lists';
  const types = { book: 'Book', podcastEpisode: 'Episode', link: 'Link' };
  const addSource = list => `<form method="post" action="${base}/${path(list.id)}">
${field('retryId', crypto.randomUUID())}${data.canSearch ? `<label>Book or episode<select name="reference">
<option value="">Choose an item or enter a link below</option>${data.choices.map(item =>
    `<option value="${h(item.uri)}">${h(types[item.kind])} · ${h(item.title)}</option>`).join('')}</select></label>` : '<label>BookHive or Voxport AT URI <input name="reference" maxlength="768"></label>'}
<label>HTTPS link <input type="url" name="url"></label><label>Link title <input name="title" maxlength="100"></label>
<button>Add to ${h(list.name)}</button></form>`;
  const edit = list => `<details><summary>${list.canApproveRename ? 'Edit list or add a book' : 'Add a BookHive book'}</summary>
${list.canApproveRename ? `<form method="post" action="/browser/club-space/edit/begin">${field('group', group.id)}${field('action', 'rename')}
<label>List name <input name="name" required maxlength="100" value="${h(list.name)}"></label>
<button>Approve rename</button></form>` : ''}
<form method="post" action="/browser/club-space/edit/begin">${field('group', group.id)}${field('action', 'add')}${field('retryId', crypto.randomUUID())}
<label>BookHive book AT URI <input name="uri" required maxlength="768"></label>
<button>Approve adding book</button></form></details>`;
  return `<div class="stack"><a href="${groupLink(group.id)}">← ${h(group.name)}</a><h1>Group lists</h1>
${editStatus === 'saved' ? '<p role="status">List change saved.</p>' : editStatus === 'other-account' ? '<p role="alert">Approve this in Grain as a group admin. You may be signed in to Grain as another account: switch accounts in Grain, then try again.</p>' : editStatus === 'failed' ? '<p role="alert">The list change could not be saved. Approve it in Grain as a group admin (you may be signed in as another account), then try again.</p>' : ''}
${data.canManage ? `<a href="${groupLink(group.id)}/settings">Group settings</a>` : ''}
${data.canSearch && data.lists.some(list => list.canAdd) ? `<form method="get" action="${base}">
<label>Search books and podcast episodes<input name="q" required maxlength="100" value="${h(data.filters?.query ?? '')}"></label>
<label>Source<select name="kind"><option value="">All sources</option>
<option value="book"${data.filters?.kind === 'book' ? ' selected' : ''}>BookHive</option>
<option value="podcastEpisode"${data.filters?.kind === 'podcastEpisode' ? ' selected' : ''}>Voxport</option></select></label>
<button>Search</button></form>${data.filters && !data.choices.length ? '<p>No matching books or episodes.</p>' : ''}` : ''}
${data.lists.map(list => `<section class="panel" id="list-${h(list.id)}"><h2>${h(list.name)}</h2><p>${h(listContribution(list.policy))}</p>
${list.entries.length ? list.entries.map(({ item, contributor, contributorName }) =>
    `<a class="row" rel="noreferrer" href="${h(item.url ?? ('https://pdsls.dev/' + encodeURIComponent(item.uri)))}">
<div><strong>${h(item.title)}</strong><p>${h(types[item.kind])} · Added by ${h(contributorName ?? contributor)}</p></div></a>`).join('') : '<p>No items yet.</p>'}
${list.canApproveEdit ? edit(list) : readOnly ? '<p>List editing and additions are unavailable on this page.</p>' : list.canAdd ? addSource(list) : '<p>Your current role or contribution access does not include adding to this list.</p>'}
</section>`).join('')}</div>`;
}

function suggestedItem(row) {
  if (row.item.kind === 'link') return `<a href="${h(row.item.url)}" rel="noopener noreferrer">${h(row.item.title)}</a>`;
  if (!row.book) {
    // Older suggestions point at a member's own BookHive record; link to that reader's BookHive profile.
    const owner = /^at:\/\/(did:[a-z]+:[A-Za-z0-9._:%-]+)\//.exec(row.item.uri)?.[1];
    return `<div class="suggested-book">${cover('BookHive book', '')}<div><strong>BookHive book</strong>
${owner ? `<p><a href="https://bookhive.buzz/profile/${h(encodeURIComponent(owner))}" rel="noopener noreferrer">On this reader’s BookHive shelves</a></p>` : ''}</div></div>`;
  }
  const title = row.book.title ?? 'BookHive book';
  return `<div class="suggested-book">${cover(title, row.book?.authors ?? '', row.book?.hiveId)}<div><strong>${h(title)}</strong>
${row.book?.authors ? `<p>${h(row.book.authors)}</p>` : ''}</div></div>`;
}

function suggestionPicker(base, search) {
  const query = search?.query ?? '';
  const results = search?.results ?? [];
  return `<section class="panel stack book-picker"><h2>Suggest a book</h2>
<form class="book-search" method="get" action="${base}/suggestions" role="search">
<label for="suggest-query">Title, author or ISBN</label><div class="book-search-row">
<input id="suggest-query" name="q" type="search" value="${h(query)}" minlength="2" maxlength="100" required autocomplete="off"><button>Search</button></div></form>
${search?.failed ? '<p role="alert">Book search is unavailable right now. Try again in a moment.</p>' : ''}
${query && !search?.failed && !results.length ? `<p>No books found for “${h(query)}”. Try the author’s last name or the ISBN.</p>` : ''}
${results.length ? `<form method="post" action="${base}/suggestions">${field('requestId', crypto.randomUUID())}${field('kind', 'book')}
<fieldset><legend>Choose a book</legend><div class="book-results">${results.map((book, index) => `<label class="book-pick">
<input type="radio" name="hiveId" value="${h(book.hiveId)}" required${index === 0 ? ' checked' : ''}>${cover(book.title, book.authors, book.hiveId)}
<span><strong>${h(book.title)}</strong>${book.authors ? h(book.authors) : ''}</span></label>`).join('')}</div></fieldset>
<label for="suggest-note">Note (optional)</label><textarea id="suggest-note" name="note" maxlength="500"></textarea>
<button>Suggest</button></form>` : ''}
<details class="paste-link"><summary>Paste a link instead</summary>
<form method="post" action="${base}/suggestions">${field('requestId', crypto.randomUUID())}${field('kind', 'link')}
<label for="suggest-url">Link (https)</label><input id="suggest-url" name="url" type="url" maxlength="2048" required pattern="https://.*" placeholder="https://">
<label for="suggest-title">Title</label><input id="suggest-title" name="title" maxlength="100" required>
<label for="suggest-link-note">Note (optional)</label><textarea id="suggest-link-note" name="note" maxlength="500"></textarea>
<button>Suggest link</button></form></details></section>`;
}

export function suggestionsView(group, data, { status, search } = {}) {
  const base = groupLink(group.id);
  return `<div class="stack"><p><a href="${base}">${h(group.name)}</a></p><h1>Book suggestions</h1>
<p class="lede">Members suggest books for the club's next pick. Stewards can promote a suggestion to the club's list.</p>
${status === 'saved' ? '<p role="status">Suggestion saved.</p>' : status === 'withdrawn' ? '<p role="status">Suggestion withdrawn.</p>' : ''}
<p>Suggestions stay in your own account. Only group members can see them, and they disappear if you leave the group.</p>
${data.spaceWrites?.suggest?.canAsk ? suggestionPicker(base, search) : ''}
${data.suggestions.length ? `<ul class="stack suggestion-list">${data.suggestions.map(row => `<li class="panel">
${suggestedItem(row)}
${row.note ? `<p>${h(row.note)}</p>` : ''}<p>${row.mine ? 'Suggested by you' : 'Suggested by ' + h(row.actor)}</p>
${row.mine && data.spaceWrites?.withdraw?.canAsk ? `<form method="post" action="${base}/suggestions/withdraw">${field('ref', row.ref)}<button class="quiet">Withdraw</button></form>` : ''}
${data.canPromote && row.item.kind === 'book' && !row.book ? `<form method="post" action="/browser/club-space/edit/begin">${field('group', group.id)}${field('action', 'add')}${field('uri', row.item.uri)}${field('retryId', crypto.randomUUID())}<button>Add to group list</button></form>` : ''}
</li>`).join('')}</ul>` : '<p>No suggestions yet. Search above to suggest the first one.</p>'}</div>`;
}

export function groupListSettingsView(group, data) {
  const base = groupLink(group.id) + '/lists';
  const policyFields = (value = { kind: 'anyMember' }) => `<label>Who can add
<select name="kind"><option value="anyMember"${value.kind === 'anyMember' ? ' selected' : ''}>Any member</option>
<option value="selectedRoles"${value.kind === 'selectedRoles' ? ' selected' : ''}>Selected roles</option>
<option value="specificPeople"${value.kind === 'specificPeople' ? ' selected' : ''}>Specific people</option></select></label>
<label>Role names or member DIDs, separated by commas<input name="who" value="${h((value.roles ?? value.people ?? []).join(', '))}"></label>`;
  return `<div class="stack"><a href="${base}">← Group lists</a><h1>Group settings</h1>
<h2>List contribution permissions</h2>
<p>Roles: member, organizer, admin.</p><p>Members: ${data.people.map(person => h(person.name + ' ' + person.did)).join(', ')}</p>
${data.lists.map(list => `<section class="panel"><h3>${h(list.name)}</h3>
<form method="post" action="/list-policy/${path(group.id)}/${path(list.id)}">
${policyFields(list.policy)}<button>Save contributors</button></form></section>`).join('')}
<section class="panel"><h2>Create a group list</h2>
<form method="post" action="${base}"><label>List name<input name="name" required maxlength="100"></label>
<label>List ID<input name="list" required pattern="[a-z0-9-]{1,64}"></label>${policyFields()}<button>Create list</button></form></section></div>`;
}

const shelfStatuses = ['reading', 'wantToRead', 'finished', 'abandoned'];

export function profileView(viewer, data, { profile, groups = [], shelf, incomplete } = {}) {
  const name = profile?.displayName || viewer.name;
  const handle = viewer.name !== viewer.id ? viewer.name : '';
  const selected = shelfStatuses.includes(shelf) ? shelf : 'reading';
  const books = data.statuses.filter(({ value }) => value.status?.endsWith('#' + selected));
  const identity = [handle && '@' + handle, profile?.pronouns].filter(Boolean).join(' · ');
  return `<section class="panel reader-profile">
<div class="reader-banner">${profile?.banner ? `<img src="${h(profile.banner)}" alt="">` : ''}</div>
<div class="reader-identity"><div class="between"><span class="avatar reader-avatar" aria-hidden="true">${h(Array.from(name)[0]?.toUpperCase())}
${profile?.avatar ? `<img src="${h(profile.avatar)}" alt="">` : ''}</span>
${profile && viewer.id ? pill('View on Bluesky', 'https://bsky.app/profile/' + path(viewer.id)) : ''}</div>
<h1>${h(name)}</h1>${identity ? `<p class="reader-handle">${h(identity)}</p>` : ''}
${profile?.description ? `<p class="prose">${h(profile.description)}</p>` : ''}
${profile?.website ? `<a rel="noreferrer" href="${h(profile.website)}">${h(new URL(profile.website).hostname)}</a>` : ''}</div></section>
<div class="columns reader-columns"><div class="stack">
<section aria-labelledby="reader-shelves"><div class="between"><h2 id="reader-shelves">Shelves</h2><span class="tag">From BookHive</span></div>
<nav class="reader-shelf-nav" aria-label="BookHive shelves">${shelfStatuses.map(status => `<a href="/profile?shelf=${status}"${status === selected ? ' aria-current="page"' : ''}>${h(label('#' + status))}</a>`).join('')}</nav>
${data.truncated ? '<p role="status">Some shelf records could not be shown.</p>' : ''}
${books.length ? books.map(card).join('') : '<p>No books on this shelf yet.</p>'}</section>
<section aria-labelledby="reader-lists"><div class="between"><h2 id="reader-lists">Book lists</h2><a href="/shelves">All shelves</a></div>
${bookListCards(data, true)}</section></div>
<aside class="panel"><h2>Clubs</h2>${incomplete ? '<p role="status">Some groups are temporarily unavailable.</p>' : ''}
${groups.length ? groups.map(group => `<a class="row" href="${h(groupLink(group.id))}">${h(group.name)}</a>`).join('') :
  incomplete ? '' : '<p>No groups to show yet.</p>'}</aside></div>`;
}

const copyField = (id, label, value) => `<div class="copy-field"><span id="${id}-label">${label}</span>
<div class="copy-row"><code id="${id}" aria-labelledby="${id}-label">${h(value)}</code><button type="button" class="quiet" data-copy="${id}" hidden>Copy</button></div></div>`;
const connectAgent = (mcpUrl, titleId, level = 2) => `<h${level} id="${titleId}">Connect your agent</h${level}>
<p>Add Collective as a remote MCP server using Streamable HTTP. Sign in with your AT Protocol account and choose what your agent can do.</p>
${copyField(titleId + '-url', 'MCP server URL', mcpUrl)}
${copyField(titleId + '-claude', 'Claude Code', `claude mcp add --transport http collective ${mcpUrl}`)}
${copyField(titleId + '-codex', 'Codex CLI', `codex mcp add collective --url ${mcpUrl}`)}
<p>Start with a read. Ask your agent, “Find my book club by name with <code>collective_discover_groups</code>. Don’t join or post.” Private clubs may be absent from public search.</p>
<details><summary>Permissions and reconnecting</summary>
<p>Choose the intended club when prompted. Reading discussions, posting and suggesting books have separate permissions. If a tool is missing, check the account and permissions before reconnecting.</p>
<p>Your client can renew access automatically. If it asks you to sign in again, reconnect the existing server. In Codex, run <code>codex mcp login collective</code> if you used the name above. Then repeat the read.</p>
<p>After posting or suggesting a book, check the discussion or suggestions again. A save can reach your account before the club lists it. Keep the original receipt and avoid submitting a duplicate.</p>
</details><p class="copy-status visually-hidden" role="status" aria-live="polite"></p>`;

export const connectView = mcpUrl => `<section class="panel connect-agent" aria-labelledby="connect-page-title">${connectAgent(mcpUrl, 'connect-page-title', 1)}</section>`;

function bookListCards(data, showEmpty) {
  const bookLists = data.shelves.filter(shelf => shelf.books.length || shelf.unmatched?.length);
  if (!bookLists.length) return showEmpty ? '<p>No book lists yet.</p>' : '';
  return `<div class="grid">${bookLists.map(shelf => `<section class="panel"><h3>${h(shelf.name)}</h3>${shelf.books.map(card).join('')}
${(shelf.unmatched ?? []).map(({ title, author }) => `<div class="row"><span class="spine" aria-hidden="true"></span>
<div><strong>${h(title)}</strong>${author ? `<p>${h(author)}</p>` : ''}</div></div>`).join('')}</section>`).join('')}</div>`;
}

const emptyShelf = {
  reading: 'Nothing on the nightstand yet. Add what you’re reading now.',
  wantToRead: 'Keep a list of books you’d like to get to.',
  finished: 'Books you finish land here.',
  abandoned: 'Books you set aside land here, no guilt.',
};

function shelfSections(data) {
  const lists = bookListCards(data);
  return `<h2>Shelves</h2><div class="grid">${shelfStatuses.map((status) => {
    const items = data.statuses.filter(({ value }) => value.status?.endsWith('#' + status));
    const add = `<a class="button quiet" href="/shelves/add?status=${status}">Add a book<span class="visually-hidden"> to ${h(label('#' + status))}</span></a>`;
    return `<section class="panel shelf"><h3>${h(label('#' + status))} <small>${items.length}</small></h3>${items.length ? items.map(card).join('') + add
      : `<div class="shelf-empty"><p>${h(emptyShelf[status])}</p>${add}</div>`}</section>`;
  }).join('')}</div>${lists ? '<h2>Book lists</h2>' + lists : ''}`;
}

export function shelvesView(viewer, data, demo) {
  return `<div class="between"><div><h1>${h(viewer.name)}</h1><p>Your BookHive library at a glance</p></div>
<div class="actions"><a class="button" href="/shelves/add">Add a book</a></div></div>
${shelfSections(data)}`;
}
// Server-rendered so it works without page scripts; each result is its own small POST form.
export function bookPickerView({ query = '', status, results = [], failed = false, notice = '' } = {}) {
  const selected = shelfStatuses.includes(status) ? status : 'reading';
  const options = current => shelfStatuses.map(value => `<option value="${value}"${value === current ? ' selected' : ''}>${h(label('#' + value))}</option>`).join('');
  return `<a href="/shelves">← Shelves</a><h1>Add a book</h1>
${notice}<form class="panel book-search" method="get" action="/shelves/add" role="search">
<label for="book-query">Title, author or ISBN</label><div class="book-search-row">
<input id="book-query" name="q" type="search" value="${h(query)}" minlength="2" maxlength="100" required autocomplete="off">
<input type="hidden" name="status" value="${selected}"><button>Search</button></div></form>
${failed ? '<p role="alert">Book search is unavailable right now. Try again in a moment.</p>' : ''}
${query && !failed ? `<section aria-labelledby="book-results"><h2 id="book-results">${results.length ? `Results for “${h(query)}”` : `No books found for “${h(query)}”`}</h2>
${results.length ? `<ul class="book-results">${results.map((book, index) => `<li class="panel book-result">${cover(book.title, book.authors, book.hiveId)}
<div><h3 id="book-${index}">${h(book.title)}</h3>${book.authors ? `<p>${h(book.authors)}</p>` : ''}
<form method="post" action="/shelves/add">${field('hiveId', book.hiveId)}
<label for="status-${index}">Shelf</label><select id="status-${index}" name="status">${options(selected)}</select>
<button aria-describedby="book-${index}">Add to shelf</button></form></div></li>`).join('')}</ul>` : '<p>Try a shorter title, the author’s last name, or the ISBN from the back cover.</p>'}</section>` : ''}`;
}

// Shown once to readers whose sign-in predates shelf writes, before the PDS approval page.
export function shelfConsentView({ title, status }) {
  const shelf = label('#' + status);
  return `<section class="panel stack shelf-consent"><h1>Allow Collective to update your BookHive shelves</h1>
<p>To put ${title ? `<strong>${h(title)}</strong>` : 'this book'} on your <strong>${h(shelf)}</strong> shelf, Collective needs one more permission from your account:
<strong>add books to and move books between your BookHive shelves</strong>. It can’t delete books, and it only touches BookHive book records in your own account.</p>
<p>You’ll approve this once on your account’s sign-in page, then come straight back here with the book added.</p>
<div class="actions"><form method="post" action="/shelves/approve">${field('action', 'continue')}<button>Continue to approve</button></form>
<form method="post" action="/shelves/approve">${field('action', 'cancel')}<button class="quiet">Cancel</button></form></div></section>`;
}

export function bookView(book, own) {
  const { title, authors, review, stars, status } = book.value;
  return `<section class="panel club">${cover(title, authors, book.value.hiveId)}<div><p class="eyebrow">BookHive</p><h1>${h(title)}</h1>
<p>By ${h(authors)}</p><p class="tag">${h(label(status))}</p>
${bookHiveUrl(book.value.hiveId) ? `<p><a rel="noreferrer" href="${bookHiveUrl(book.value.hiveId)}">Open in BookHive</a></p>` : ''}
${book.uri ? `<p><a rel="noreferrer" href="https://pdsls.dev/${encodeURIComponent(book.uri)}">View AT Protocol record</a></p>` : ''}</div></section>
<section><h2>Rating and review</h2><div class="panel">${stars ? `<strong>${stars / 2} / 5 stars</strong>` : '<p>No rating yet.</p>'}
${review ? `<p class="prose">${h(review)}</p>` : ''}
${own ? `<form method="post" action="${bookLink(book.id)}/review"><label for="stars">Your rating</label>
<select name="stars" id="stars"><option value="">No rating</option>${Array.from({ length: 10 }, (_, index) => `<option value="${index + 1}"${index + 1 === stars ? ' selected' : ''}>${(index + 1) / 2} stars</option>`).join('')}</select>
<label for="review">Your review</label><textarea id="review" name="review" maxlength="15000">${h(review)}</textarea><button>Save review</button></form>` : ''}</div></section>`;
}

// Shown before a member's first write to a club, ahead of their own account's approval page.
export function spaceConsentView({ group, action }) {
  const name = group.name || 'this club';
  const doing = { post: 'post your response', finish: 'mark this section as read', suggest: 'save your suggestion', withdraw: 'withdraw your suggestion' }[action] ?? 'save this';
  return `<section class="panel stack space-consent"><h1>Allow Collective to save your posts in ${h(name)}</h1>
<p>To ${h(doing)}, Collective needs one more permission from your account, just for <strong>${h(name)}</strong>:
<strong>post discussion responses, mark sections as read, and add or withdraw book suggestions</strong> in this club’s private member Space.</p>
<p>These records stay in your own account and only this club’s members can see them. It doesn’t cover any other club, and it can’t edit or delete your responses.</p>
<p>You’ll approve this once for this club on your account’s sign-in page, then come straight back with your change saved.</p>
<div class="actions"><form method="post" action="/club-writes/approve">${field('action', 'continue')}<button>Continue to approve</button></form>
<form method="post" action="/club-writes/approve">${field('action', 'cancel')}<button class="quiet">Cancel</button></form></div></section>`;
}

const spaceNotices = {
  cancelled: ['status', 'Nothing was saved. You can try again whenever you’re ready.'],
  declined: ['status', 'Nothing was saved because the club permission wasn’t approved.'],
  'other-account': ['alert', 'Nothing was saved: the approval came from a different account. Sign in to your account’s approval page as yourself, then try again.'],
  unavailable: ['alert', 'Nothing was saved: your membership or this club’s settings no longer allow it.'],
  failed: ['alert', 'Nothing was saved. Please try again.'],
};
export function spaceNotice(reason) {
  const notice = spaceNotices[reason];
  return notice ? `<p role="${notice[0]}">${h(notice[1])}</p>` : '';
}

const relative = (value, now) => {
  const seconds = Math.round((Date.parse(value) - now) / 1000);
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  const [unit, size] = units.find(([, size]) => Math.abs(seconds) >= size) ?? ['second', 1];
  return Math.abs(seconds) < 60 ? 'just now' : new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' }).format(Math.round(seconds / size), unit);
};
const plural = (count, word, many = word + 's') => `${count} ${count === 1 ? word : many}`;
const initial = value => h(Array.from(String(value ?? '?'))[0]?.toUpperCase() ?? '?');

export function threadView(group, thread, { readOnly = false, spaceWrites = false, canFinish = spaceWrites, demo = false,
  viewer, now = Date.now() } = {}) {
  const action = threadLink(group.id, thread.section.id);
  const section = thread.section;
  const club = group.club;
  const sections = club?.sections ?? [];
  const index = sections.findIndex(item => item.id === section.id);
  const book = group.list?.find(({ id }) => id === club?.book);
  const meetup = club?.meetings?.find(entry => entry.section?.id === section.id)?.meeting;
  const pages = section.startPage !== undefined && section.endPage !== undefined ? `${section.startPage}–${section.endPage}` : '';
  const about = pages ? `pages ${pages}` : 'this section';
  const prompts = (Array.isArray(thread.prompts) ? thread.prompts : []).filter(item => typeof item === 'string' && item.trim()).slice(0, 10);
  const profiles = new Map((group.memberProfiles ?? []).map(item => [item.did, item]));
  const person = did => profiles.get(did) ?? { did, name: did };
  const roots = thread.posts.filter(post => !post.parent);
  const replies = ref => thread.posts.filter(({ parent }) => parent === ref);
  const hidden = thread.hiddenCount ?? (thread.hiddenSpoilers ? 1 : 0);
  const total = thread.posts.length + hidden;
  const empty = total === 0;
  const viewerName = viewer?.name ?? viewer?.id;
  let replyIndex = 0;
  const composer = (parent = '') => { const id = parent ? `reply-${replyIndex += 1}` : 'thread-response'; return `<form class="${parent ? 'thread-reply-form' : 'thread-composer'}" method="post" action="${action}">${field('requestId', crypto.randomUUID())}
${parent ? field('parent', parent) : ''}${parent ? '' : `<span class="avatar thread-avatar" aria-hidden="true">${initial(viewerName)}${viewer ? face(viewer.id) : ''}</span>`}
<div class="thread-composer-body"><label for="${id}" class="visually-hidden">${parent ? 'Reply' : 'Your response'}</label>
<textarea id="${id}" name="text" required maxlength="2000" rows="${parent ? 2 : 3}" placeholder="${parent ? 'Write a reply' : `Share a thought, a quote or a question about ${h(about)}`}"></textarea>
<div class="thread-composer-actions">${(spaceWrites || demo) ? '<label class="thread-spoiler-toggle"><input type="checkbox" name="spoiler"> Hide as a spoiler</label>' : '<span></span>'}
<button>${parent ? 'Post reply' : 'Post'}</button></div></div></form>`; };
  const byline = post => {
    const who = person(post.actor);
    return `<span class="avatar thread-avatar" aria-hidden="true">${initial(who.name)}${face(post.actor)}</span>
<div class="thread-post-body"><p class="thread-byline"><strong>${h(who.name)}</strong>${who.handle ? ` <span>@${h(who.handle)}</span>` : ''}${post.actor === viewer?.id ? ' <span>(you)</span>' : ''}${Number.isFinite(Date.parse(post.createdAt)) ? ` · <time datetime="${h(post.createdAt)}" title="${h(date(post.createdAt))}">${h(relative(post.createdAt, now))}</time>` : ''}${post.spoiler ? ' · <span class="thread-spoiler-tag">Spoiler</span>' : ''}</p>
<p class="prose">${h(post.text)}</p>`;
  };
  // Replies are validated against the default (unrevealed) thread, so a spoiler root shown only
  // through "Show anyway" can't take a reply until the viewer has finished the section.
  const revealedOnly = post => post.spoiler && !thread.finished && post.actor !== viewer?.id;
  const card = post => {
    const children = replies(post.ref);
    const count = children.length ? ` <span>· ${plural(children.length, 'reply', 'replies')}</span>` : '';
    return `<article class="thread-post">${byline(post)}
${children.length ? `<div class="thread-replies">${children.map(reply => `<div class="thread-reply">${byline(reply)}</div></div>`).join('')}</div>` : ''}
${readOnly ? (children.length ? `<p class="thread-post-meta">${plural(children.length, 'reply', 'replies')}</p>` : '')
    : revealedOnly(post) ? `<p class="thread-post-meta">Mark this section read to reply${children.length ? ` · ${plural(children.length, 'reply', 'replies')}` : ''}</p>`
      : `<details class="thread-reply-toggle"><summary>Reply${count}</summary>${composer(post.ref)}</details>`}</div></article>`;
  };
  const roster = club?.sectionRoster?.section === section.id ? club.sectionRoster : undefined;
  const finishedSet = new Set(roster?.finished ?? []);
  const rosterList = roster ? [...roster.members].sort((a, b) => (a === viewer?.id) - (b === viewer?.id) || finishedSet.has(b) - finishedSet.has(a)).slice(0, 30) : [];
  const nextSection = index >= 0 ? sections[index + 1] : undefined;
  const crumbs = `<nav aria-label="Breadcrumb" class="breadcrumb"><a href="${groupLink(group.id)}">${h(group.name)}</a><span aria-hidden="true">/</span>
${club ? `<a href="${groupLink(group.id)}/club">Book club</a><span aria-hidden="true">/</span>` : ''}<span aria-current="page">${index >= 0 ? `Section ${index + 1}` : h(section.name)}</span></nav>`;
  const chips = [index >= 0 && sections.length ? `Section ${index + 1} of ${sections.length}` : '', pages ? `Pages ${pages}` : section.range ?? '']
    .filter(Boolean).map(item => `<span class="thread-chip">${h(item)}</span>`).join('')
    + (meetup ? `<span class="thread-chip thread-chip-meetup">Discuss <time datetime="${h(meetup.startsAt)}">${h(date(meetup.startsAt))}</time></span>` : '');
  const finish = thread.finished
    ? '<p class="thread-read" role="status"><span aria-hidden="true">✓</span> You’ve read this section</p>'
    : canFinish ? `<form method="post" action="${action}/finish"><button class="thread-finish">Mark section as read</button></form><p class="thread-note">Spoilers stay hidden until you do.</p>`
      : demo ? `<form method="post" action="/section-progress/${path(group.id)}/${path(section.id)}"><button class="thread-finish">Mark section as read</button></form><p class="thread-note">Spoilers stay hidden until you do.</p>` : '';
  return `<div class="thread-page">${crumbs}
<section class="thread-hero" aria-labelledby="thread-title">${book ? `<div class="thread-cover">${cover(book.value.title, book.value.authors, book.value.hiveId)}</div>` : ''}
<div class="thread-hero-text">${book ? `<p class="thread-book">${h(book.value.title)}</p>` : ''}<h1 id="thread-title">${h(section.name)}</h1>${chips ? `<div class="thread-chips">${chips}</div>` : ''}</div>
${finish ? `<div class="thread-hero-action">${finish}</div>` : ''}</section>
<div class="thread-layout"><div class="thread-main">
${prompts.length ? `<section class="thread-prompts" aria-labelledby="thread-prompts-title"><h2 id="thread-prompts-title">Questions to get started</h2><ol>${prompts.map(item => `<li>${h(item)}</li>`).join('')}</ol></section>` : ''}
<section id="discussion" class="thread-discussion" aria-labelledby="thread-discussion-title"><div class="thread-discussion-head"><h2 id="thread-discussion-title">Discussion</h2><span>${empty ? 'No responses yet' : plural(total, 'response')}</span></div>
${readOnly ? '' : composer()}
${empty ? `<div class="thread-empty"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>
<p class="thread-empty-title">Nobody has posted yet</p><p>Be the first to share a thought about ${h(about)}.</p>
${prompts.length && !readOnly ? `<div class="thread-prompt-picker" data-prompt-chips hidden><p>Not sure where to start? Pick a question.</p><div>${prompts.map(item => `<button type="button" data-prompt="${h(item)}">${h(item)}</button>`).join('')}</div></div>` : ''}</div>` : ''}
${hidden && !thread.finished && !thread.revealed ? `<div class="thread-spoiler-gate"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-2.4 3"/><path d="M6.6 6.6C4.4 8.1 3 12 3 12s4 6 9 6a9 9 0 0 0 4.4-1.1"/></svg>
<span>${hidden === 1 ? '1 response is hidden as a spoiler' : `${hidden} responses are hidden as spoilers`} until you finish this section.</span>
<a class="thread-reveal" href="${action}?spoilers=show#discussion">Show anyway</a></div>` : ''}
${roots.map(card).join('')}</section></div>
<aside class="thread-aside">${roster ? `<section class="thread-finished" aria-labelledby="thread-finished-title"><h2 id="thread-finished-title">Who’s finished</h2>
<p><strong>${h(finishedSet.size)} of ${h(roster.total)}</strong> members have read this section</p>
<progress aria-label="Members who finished this section" value="${h(finishedSet.size)}" max="${h(roster.total)}"></progress>
<ul>${rosterList.map(did => { const who = person(did); return `<li><span class="avatar" aria-hidden="true">${initial(who.name)}${face(did)}</span><span>${h(who.handle ?? who.name)}${did === viewer?.id ? ' (you)' : ''}</span>${finishedSet.has(did) ? '<strong>Read</strong>' : ''}</li>`; }).join('')}</ul></section>` : ''}
${sections.length ? `<section class="thread-schedule" aria-labelledby="thread-schedule-title"><h2 id="thread-schedule-title">Reading schedule</h2><ol>${sections.map((item, number) => {
    const when = club.meetings?.find(entry => entry.section?.id === item.id)?.meeting;
    const range = item.startPage !== undefined && item.endPage !== undefined ? `Pages ${item.startPage}–${item.endPage}` : '';
    const detail = [range, when ? date(when.startsAt) : ''].filter(Boolean).map(h).join(' · ');
    return `<li${item.id === section.id ? ' aria-current="page"' : ''}><span class="thread-step" aria-hidden="true">${number + 1}</span><a href="${threadLink(group.id, item.id)}"><strong>${h(item.name)}</strong>${detail ? `<span>${detail}</span>` : ''}</a></li>`;
  }).join('')}</ol>${nextSection ? `<a class="thread-next" href="${threadLink(group.id, nextSection.id)}">Next section</a>` : ''}</section>` : ''}</aside></div></div>
${prompts.length && !readOnly && empty ? '<script type="module" src="/section-prompts.js"></script>' : ''}`;
}
