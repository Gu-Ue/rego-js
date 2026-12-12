// UTC layouts use the fields of Go's reference date.
const layouts = new Map(Object.entries({
  RFC3339: '2006-01-02T15:04:05Z07:00',
  RFC3339Nano: '2006-01-02T15:04:05.999999999Z07:00',
  RFC822: '02 Jan 06 15:04 MST', RFC822Z: '02 Jan 06 15:04 -0700',
  RFC850: 'Monday, 02-Jan-06 15:04:05 MST',
  RFC1123: 'Mon, 02 Jan 2006 15:04:05 MST', RFC1123Z: 'Mon, 02 Jan 2006 15:04:05 -0700',
  ANSIC: 'Mon Jan _2 15:04:05 2006', UnixDate: 'Mon Jan _2 15:04:05 MST 2006',
  RubyDate: 'Mon Jan 02 15:04:05 -0700 2006', Kitchen: '3:04PM',
  DateTime: '2006-01-02 15:04:05', DateOnly: '2006-01-02', TimeOnly: '15:04:05',
  Stamp: 'Jan _2 15:04:05', StampMilli: 'Jan _2 15:04:05.000',
  StampMicro: 'Jan _2 15:04:05.000000', StampNano: 'Jan _2 15:04:05.000000000',
}));
const months = 'January February March April May June July August September October November December'.split(' ');
const tokens = /2006|January|Jan|Monday|Mon|MST|PM|pm|[Z-]07(?::?00)?|[.,](?:0+|9+)|01|02|_2|03|04|05|06|15|[1-5]|./gs;
const fields = (layout) => (layouts.get(layout) ?? layout).match(tokens) ?? [];
const pad = (x) => String(x).padStart(2, '0');

export function formatLayout(layout, [y, m, d], [hour, min, sec], weekday, ns) {
  const shortHour = hour % 12 || 12;
  const values = {
    '2006': y, '06': pad(y % 100), January: months[m-1], Jan: months[m-1].slice(0,3),
    Monday: weekday, Mon: weekday.slice(0,3), '01': pad(m), 1: m, '02': pad(d), 2: d,
    _2: String(d).padStart(2), 15: pad(hour), 3: shortHour, '03': pad(shortHour),
    4: min, '04': pad(min), 5: sec, '05': pad(sec), PM: hour < 12 ? 'AM' : 'PM',
    pm: hour < 12 ? 'am' : 'pm', MST: 'UTC',
  };
  return fields(layout).map((token) => {
    if (/^Z07/.test(token)) return 'Z';
    if (/^-07/.test(token)) return '+' + token.slice(1).replace('7', '0');
    if (/^[.,][09]/.test(token)) {
      let digits = String(ns).padStart(9,'0').slice(0,token.length-1);
      if (token[1] === '9') digits = digits.replace(/0+$/, '');
      return digits && token[0] + digits;
    }
    return values[token] ?? token;
  }).join('');
}

const patterns = {
  '2006': /\d{4}/, '06': /\d{2}/, Jan: /[A-Za-z]{3}/, January: /[A-Za-z]+/,
  Mon: /Sun|Mon|Tue|Wed|Thu|Fri|Sat/, Monday: /Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday/, MST: /UTC|GMT/, PM: /AM|PM/, pm: /am|pm/,
  _2: / ?\d{1,2}/, '15': /\d{1,2}/,
};
function fieldPattern(token) {
  if (patterns[token]) return patterns[token].source;
  if (/^[1-5]$/.test(token)) return '\\d{1,2}';
  if (/^0[1-5]$/.test(token)) return '\\d{2}';
  if (/^[Z-]07/.test(token)) return (token[0] === 'Z' ? 'Z|' : '') + '[+-]' + token.slice(1).replace(/\d/g,'\\d');
  if (/^[.,]0/.test(token)) return '[.,]\\d{' + (token.length - 1) + '}';
  if (/^[.,]9/.test(token)) return '[.,]\\d+';
  return token.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
}

// Go also accepts a fraction after seconds when the layout omits it.
export function parseLayout(layout, text) {
  const parts = fields(layout);
  const values = {};
  for (const [i, token] of parts.entries()) {
    const match = new RegExp('^(?:' + fieldPattern(token) + ')').exec(text);
    if (!match && /^[.,]9/.test(token)) continue;
    if (!match) return null;
    const value = match[0];
    text = text.slice(value.length);
    if (/^[Z-]07/.test(token)) values.zone = value;
    else if (/^[.,][09]/.test(token)) values.frac = value;
    else values[token] = value;
    if ((token === '05' || token === '5') && !/^[.,][09]/.test(parts[i+1])) {
      values.frac = /^[.,]\d+/.exec(text)?.[0] ?? '';
      text = text.slice(values.frac.length);
    }
  }
  if (text) return null;
  const v = values;
  const year = v['2006'] ?? (v['06'] ? (Number(v['06']) < 69 ? 2000 : 1900) + Number(v['06']) : 0);
  const monthName = v.Jan ?? v.January;
  const month = monthName ? months.findIndex((s) =>
    (v.Jan ? s.slice(0,3) : s).toLowerCase() === monthName.toLowerCase()) + 1 : v['01'] ?? v[1] ?? 1;
  let hour = Number(v[15] ?? v['03'] ?? v[3] ?? 0);
  if (v.PM || v.pm) {
    if (hour > 12) return null;
    hour = hour % 12 + ((v.PM ?? v.pm).toLowerCase() === 'pm' ? 12 : 0);
  }
  return [year, month, v['02'] ?? v[2] ?? v._2 ?? 1, hour, v['04'] ?? v[4] ?? 0,
    v['05'] ?? v[5] ?? 0, v.frac, v.zone ?? 'Z'];
}
