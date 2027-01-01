'use strict';
// Reads a library search. Words for a kind, a site, a day or a length become rules; every other word is
// looked for in the names. A word that became a rule still finds a file with that word in its name. A short
// one has to stand alone there, so “gif” doesn’t find “gift”. English words only.
{
  const KINDS = {video:'Videos', gif:'GIFs', picture:'Pictures', sound:'Sounds'};
  const KIND_WORDS = {video:'video', videos:'video', gif:'gif', gifs:'gif', picture:'picture', pictures:'picture', pic:'picture', pics:'picture',
    photo:'picture', photos:'picture', image:'picture', images:'picture', sound:'sound', sounds:'sound', audio:'sound'};
  const SITE_WORDS = {youtube:'YouTube', twitch:'Twitch', kick:'Kick', x:'X', twitter:'X', instagram:'Instagram', insta:'Instagram',
    tiktok:'TikTok', reddit:'Reddit', vimeo:'Vimeo'};
  const WEEK = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const UNITS = {s:1, sec:1, secs:1, second:1, seconds:1, m:60, min:60, mins:60, minute:60, minutes:60, h:3600, hour:3600, hours:3600};
  const midnight = (now, back = 0) => { const day = new Date(now); day.setDate(day.getDate()-back); day.setHours(0,0,0,0); return day.getTime(); };
  // The day a file was added, as a person would say it.
  window.dayName = (ms, now = Date.now()) => {
    const day = midnight(ms);
    if (day === midnight(now)) return 'Today';
    if (day === midnight(now,1)) return 'Yesterday';
    const year = new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : {year:'numeric'};
    return new Date(ms).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',...year}).replace(',','');
  };
  window.dayOf = ms => midnight(ms);
  function dayRule(word, now) {
    const back = word === 'today' ? 0 : word === 'yesterday' ? 1 : WEEK.includes(word) ? (new Date(now).getDay()-WEEK.indexOf(word)+7)%7 : -1;
    if (back < 0) return;
    const from = midnight(now,back), to = midnight(now,back-1);
    return {type:'day', label:word[0].toUpperCase()+word.slice(1), test:row => row.addedMs >= from && row.addedMs < to};
  }
  // “26 dec”, “Sat 26 December”, “dec 26 2025”: a day as the library writes it. No year means the last one there was.
  const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?', DATE = new RegExp(`^(?:(?:sun|mon|tue|wed|thu|fri|sat)(?:day|sday|nesday|rsday|urday)? )?(?:(\\d{1,2}) ${MONTH}|${MONTH} (\\d{1,2}))(?: (20\\d\\d))?(?= |$)`);
  function dateRule(rest, now) {
    const m = DATE.exec(rest);
    if (!m) return;
    const month = MONTHS.indexOf(m[2] || m[3]), date = +(m[1] || m[4]), at = year => new Date(year,month,date);
    let day = at(+m[5] || new Date(now).getFullYear());
    if (!m[5] && day > now) day = at(day.getFullYear()-1);
    if (day.getDate() !== date || day.getMonth() !== month) return;
    const from = day.getTime(), to = midnight(from,-1);
    return {type:'day', label:dayName(from,now), took:m[0], test:row => row.addedMs >= from && row.addedMs < to};
  }
  // Weeks start on Monday.
  function weekRule(rest, now) {
    const m = /^(this|last) week(?= |$)/.exec(rest);
    if (!m) return;
    const back = (new Date(now).getDay()+6)%7 + (m[1] === 'last' ? 7 : 0), from = midnight(now,back), to = midnight(now,back-7);
    return {type:'day', label:m[1] === 'last' ? 'Last week' : 'This week', took:m[0], test:row => row.addedMs >= from && row.addedMs < to};
  }
  // “over 30 s”, “longer than 2 min”, “under 1:30”, “> 45s”.
  const LENGTH = /^(over|above|longer than|more than|>|under|below|shorter than|less than|<) ?(?:(\d{1,3}):(\d\d)|(\d{1,4}(?:\.\d)?) ?([a-z]+))(?= |$)/;
  function lengthRule(rest) {
    const m = LENGTH.exec(rest);
    if (!m || !m[2] && !Object.hasOwn(UNITS,m[5])) return;
    const seconds = m[2] ? m[2]*60 + +m[3] : m[4]*UNITS[m[5]], over = /^(over|above|longer|more|>)/.test(m[1]);
    const said = m[2] ? m[2]+':'+m[3] : m[4]+' '+(UNITS[m[5]] === 1 ? 's' : UNITS[m[5]] === 60 ? 'min' : 'h');
    return {type:over ? 'over' : 'under', label:(over ? 'Longer than ' : 'Shorter than ')+said, took:m[0],
      test:row => row.durationMs > 0 && (over ? row.durationMs > seconds*1000 : row.durationMs < seconds*1000)};
  }
  function wordRule(word, now) {
    if (Object.hasOwn(KIND_WORDS,word)) { const kind = KIND_WORDS[word]; return {type:'kind', label:KINDS[kind], test:row => row.kind === kind}; }
    if (Object.hasOwn(SITE_WORDS,word)) { const site = SITE_WORDS[word]; return {type:'site', label:'From '+site, test:row => row.site === site}; }
    return dayRule(word,now);
  }
  // A short word has to stand alone in a name: “x” isn’t looked for inside “fox”.
  const inName = (text, took) => took.length > 3 ? text.includes(took) : text.split(/[^\p{L}\p{N}]+/u).includes(took);
  window.readSearch = (query, now = Date.now()) => {
    let rest = query.trim().toLowerCase().replace(/\s+/g,' ');
    const rules = [], words = [];
    while (rest) {
      const [word] = rest.split(' ',1);
      let rule = lengthRule(rest) || dateRule(rest,now) || weekRule(rest,now), took = rule?.took;
      if (!rule && (rule = wordRule(word,now))) took = word;
      if (!rule && /^(from|on|in|last)$/.test(word)) {
        // “from yesterday” and “on Twitch” are one thought. “from” by itself is a word like any other.
        const next = rest.slice(word.length+1).split(' ',1)[0];
        if ((rule = next && wordRule(next,now))) took = word+' '+next;
      }
      if (rule) rules.push({...rule,took});
      else words.push(word);
      rest = rest.slice((rule ? took : word).length).trim();
    }
    const groups = Map.groupBy(rules,rule => rule.type);
    return {
      chips:[...new Set(rules.map(rule => rule.label))],
      // `text` is everything a file can be found by, in small letters.
      hits:(row, text) => words.every(word => text.includes(word)) &&
        [...groups.values()].every(some => some.some(rule => rule.test(row) || inName(text,rule.took))),
    };
  };
  // Searches worth trying: each finds something here, and none finds everything.
  window.searchIdeas = (rows, now = Date.now()) => {
    const seen = new Set(), kinds = [...new Set(rows.map(row => row.kind))], sites = [...new Set(rows.map(row => row.site).filter(Boolean))];
    const kind = kinds.find(one => one !== 'video'), site = sites[0]?.toLowerCase();
    const days = ['today','yesterday',...WEEK].filter(day => rows.some(dayRule(day,now).test));
    const tries = [kind && days[0] && kind+' '+days[0], site && site+' over 30 s', days[1] && (kind ? '' : 'video ')+days[1], site, kind, days[0], 'over 1 min', 'under 30 s'];
    return tries.filter(one => {
      if (!one || seen.size > 2) return false;
      const {hits} = readSearch(one,now), found = rows.filter(row => hits(row,row.filename.toLowerCase())), key = found.map(row => row.id).join();
      return found.length && found.length < rows.length && !seen.has(key) && seen.add(key);
    });
  };
}
