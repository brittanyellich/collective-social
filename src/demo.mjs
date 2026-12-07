const bookType = 'buzz.bookhive.book';
export const members = {
  maya: { id: 'maya', did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', name: 'Maya Chen', groups: ['overcommitted', 'paperback'] },
  theo: { id: 'theo', did: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb', name: 'Theo Rivera', groups: ['overcommitted'] },
  priya: { id: 'priya', did: 'did:plc:cccccccccccccccccccccccc', name: 'Priya Patel', groups: ['paperback'] },
};

function book(id, title, authors, status, extra = {}) {
  const repo = { maya: 'a', theo: 'b', priya: 'c' }[id];
  return { uri: `at://did:plc:${repo.repeat(24)}/${bookType}/3n3ungtvsp2s${repo}`, value: {
    $type: bookType, hiveId: `demo-${id}`, title, authors, createdAt: '2026-12-01T19:00:00Z',
    status: `buzz.bookhive.defs#${status}`, ...extra,
  } };
}

export const books = {
  quantum: book('maya', 'An Introduction to Quantum Computing for Computer Engineers', 'Marcus Stephen Edwards', 'reading', {
    hiveId: 'bk_XqaL88wECu1yiTDnVDZI',
    hiveBookUri: 'at://did:plc:enu2j5xjlqsjaylv3du4myh4/buzz.bookhive.catalogBook/bk_XqaL88wECu1yiTDnVDZI',
    bookProgress: { currentPage: 160, currentChapter: 5, updatedAt: '2026-12-01T19:00:00Z' },
  }),
  frankenstein: book('theo', 'Frankenstein', 'Mary Shelley', 'reading', { stars: 9, review: 'The nested narrators surprised me.' }),
  persuasion: book('priya', 'Persuasion', 'Jane Austen', 'reading', { stars: 10 }),
};

export const podcast = {
  kind: 'podcastEpisode',
  uri: 'at://did:plc:dddddddddddddddddddddddd/live.voxport.podcast.episode/3n3ungtvsp2sd',
  title: 'Taking Care of Your Qubits',
};

export const groups = {
  overcommitted: { id: 'overcommitted', name: 'Overcommitted Book Club', initials: 'OC',
    description: 'A reading group for curious software people.',
    roles: { maya: ['member', 'admin', 'organizer'], theo: ['member'] },
    listDefinitions: [
      { id: 'suggestions', name: 'Suggestions', policy: { kind: 'anyMember' } },
      { id: 'club-picks', name: 'Club picks', policy: { kind: 'selectedRoles', roles: ['organizer'] } },
    ],
    list: ['quantum', 'frankenstein'], reading: { maya: 'quantum', theo: 'frankenstein' },
    club: { book: 'quantum', current: 'chapter-5', meeting: { $type: 'community.lexicon.calendar.event',
      name: 'Chapter 5 meetup', startsAt: '2026-12-11T09:00:00-08:00', createdAt: '2026-12-01T19:00:00Z' },
      sections: [{ id: 'chapter-4', name: 'Working with Qubits', range: 'Chapter 4' },
        { id: 'chapter-5', name: 'Taking Care of Your Qubits', range: 'Chapter 5 · Pages 153–169' },
        { id: 'chapter-6', name: 'What comes next', range: 'Chapter 6' }],
    },
  },
  paperback: { id: 'paperback', name: 'The Paperback Table', initials: 'PT',
    description: 'A small club for classics and conversation.',
    roles: { priya: ['member', 'admin', 'organizer'] },
    listDefinitions: [{ id: 'suggestions', name: 'Suggestions', policy: { kind: 'anyMember' } }],
    list: ['persuasion'], reading: { priya: 'persuasion' },
    club: { book: 'persuasion', current: 'opening', sections: [{ id: 'opening', name: 'The opening chapters', range: 'Chapters 1–3' }] },
  },
};

export const shelves = {
  maya: [{ name: 'Club reads', books: ['quantum'] }],
  theo: [{ name: 'Classics', books: ['frankenstein'] }],
  priya: [{ name: 'Favorite fiction', books: ['persuasion'] }],
};

export function member(id) {
  return Object.hasOwn(members, id) ? members[id] : undefined;
}
