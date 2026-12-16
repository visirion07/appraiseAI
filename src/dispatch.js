import { dispatchTerritories, territoryName } from './model.js';

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function shiftActive(profile, day, clock) {
  const startsToday = profile.days.includes(day);
  if (profile.allDay) return startsToday;
  if (profile.start < profile.end)
    return startsToday && profile.start <= clock && clock < profile.end;
  const yesterday = day === 1 ? 7 : day - 1;
  return (
    (startsToday && clock >= profile.start) ||
    (profile.days.includes(yesterday) && clock < profile.end)
  );
}

export async function recommendDispatch(config, rawTerritory, now, readWorkload) {
  const requested = territoryName(rawTerritory);
  const territory =
    dispatchTerritories(config).find((t) => t.toLowerCase() === requested.toLowerCase()) ||
    requested;
  const roster = config.dispatch;
  const result = {
    territory,
    timeZone: roster?.timeZone || '',
    checkedAt: now.toISOString(),
    recommendedId: '',
    candidates: [],
    reason: '',
  };
  if (!roster?.profiles.length || !territory) {
    result.reason = roster?.profiles.length
      ? 'Select an inspection territory to find an executive on shift.'
      : 'Set up field territories and shifts in Team permissions to receive recommendations.';
    return result;
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: roster.timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const local = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const day = weekdays.indexOf(local.weekday) + 1;
  const clock = local.hour + ':' + local.minute;
  const eligible = config.fieldTeam
    .map((id) => roster.profiles.find((p) => p.accountId === id))
    .filter(
      (p) =>
        p &&
        p.territories.some((t) => t.toLowerCase() === territory.toLowerCase()) &&
        shiftActive(p, day, clock),
    );

  // Limit concurrent Graph requests across the firm's configured field team.
  for (let i = 0; i < eligible.length; i += 8) {
    const batch = await Promise.all(
      eligible.slice(i, i + 8).map(async (profile) => {
        let workload = null;
        try {
          const page = await readWorkload(profile.accountId);
          if (Array.isArray(page?.titles) && typeof page.more === 'boolean') {
            workload = { count: page.titles.length, more: page.more };
          }
        } catch {
          // An unreadable Graph workload has no comparable count.
        }
        return {
          accountId: profile.accountId,
          shift: profile.allDay ? 'All day' : profile.start + '–' + profile.end,
          workload,
        };
      }),
    );
    result.candidates.push(...batch);
  }
  const readable = result.candidates.filter((p) => p.workload);
  const complete = readable.filter((p) => !p.workload.more);
  if (complete.length) {
    complete.sort((a, b) => a.workload.count - b.workload.count);
    result.recommendedId = complete[0].accountId;
    result.reason =
      'On shift in ' +
      territory +
      ' with the lowest visible workload among complete counts. Ties use field team order.';
  } else if (readable.length) {
    result.recommendedId = readable[0].accountId;
    result.reason =
      'On shift in ' +
      territory +
      '. Every readable workload has more results. Field team order selects the recommendation.';
  } else {
    result.reason = eligible.length
      ? 'Teamwork Graph workload is unavailable for the executives on shift. Choose an executive manually.'
      : 'No configured executive covers ' +
        territory +
        ' on the current shift. Choose an executive manually.';
  }
  return result;
}
