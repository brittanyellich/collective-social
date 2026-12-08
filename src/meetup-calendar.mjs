const text = value => value.replace(/[\\;,\r\n]/g, char =>
  char === '\r' ? '' : char === '\n' ? '\\n' : '\\' + char);

function utc(value) {
  return new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function fold(line) {
  const encoder = new TextEncoder();
  let result = '';
  let bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

export function meetupCalendar({ group, eventKey, meeting, section }) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Collective Social//Club Meetups//EN',
    'BEGIN:VEVENT',
    `UID:${text(group)}-${eventKey}@collectivesocial.app`,
    `DTSTAMP:${utc(meeting.createdAt)}`,
    `DTSTART:${utc(meeting.startsAt)}`,
    `SUMMARY:${text(meeting.name)}`,
    ...(section ? [`DESCRIPTION:${text(section.range === section.name ? section.name : section.name + ' · ' + section.range)}`] : []),
    'CLASS:PRIVATE', 'END:VEVENT', 'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}
