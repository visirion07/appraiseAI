import { areaKey, clean, coordinates, requireThat, rosterMember, territoryName } from './model.js';

const inAddress = (address, name) =>
  name && (' ' + areaKey(address) + ' ').includes(' ' + name + ' ');

function matchRank(areas, intake) {
  const codes = areas.map(areaKey).filter(Boolean);
  const postal = areaKey(intake.postalCode).replaceAll(' ', '');
  if (postal && codes.some((code) => code.replaceAll(' ', '') === postal)) return 3;
  if (codes.includes(areaKey(intake.territory))) return 2;
  return codes.some((code) => inAddress(intake.address, code)) ? 1 : 0;
}

function distanceScore(a, b) {
  const radians = (value) => (Number(value) * Math.PI) / 180;
  const [lat, lng] = a.split(',').map(radians);
  const [otherLat, otherLng] = b.split(',').map(radians);
  // The haversine is monotonic in great-circle distance.
  return (
    Math.sin((otherLat - lat) / 2) ** 2 +
    Math.cos(lat) * Math.cos(otherLat) * Math.sin((otherLng - lng) / 2) ** 2
  );
}

export function closestOffice(locations, intake) {
  if (!locations.length) return null;
  if (locations.length === 1) return locations[0];
  if (intake.coordinates && locations.every((o) => o.coordinates)) {
    const ranked = locations
      .map((office) => ({
        office,
        distance: distanceScore(intake.coordinates, office.coordinates),
      }))
      .sort((a, b) => a.distance - b.distance);
    return ranked[0].distance === ranked[1].distance ? null : ranked[0].office;
  }
  // Prefer exact property PIN, then locality, then address text. At equal precision the
  // firm's office catchment takes precedence over an employee's coverage.
  const matches = locations.map((office) => {
    const declared = matchRank([office.name, ...office.areas], intake);
    const staff = matchRank(
      office.employees.flatMap((p) => p.areas),
      intake,
    );
    const score = Math.max(declared ? declared * 2 + 1 : 0, staff * 2);
    return { office, score };
  });
  const highest = Math.max(...matches.map((m) => m.score));
  const best = matches.filter((m) => m.score === highest);
  return highest && best.length === 1 ? best[0].office : null;
}

export function eligibleField(office, intake) {
  return (
    office?.employees.filter((p) => p.role !== 'office' && matchRank(p.areas, intake) > 0) || []
  );
}

export function beforeAcceptance(c) {
  return (
    !!c.routing &&
    c.phase !== 'Assignment rejected' &&
    !c.accepted &&
    ['New request', 'Assigned'].includes(c.status)
  );
}

export function canReplaceFailedAssignment(c, config, issue) {
  return (
    beforeAcceptance(c) &&
    !!c.pending?.error &&
    !c.pending.token &&
    ['readyForProcessing', 'routeOffice', 'assign', 'overrideField'].includes(c.pending.kind) &&
    [config.mapping['New request'], config.mapping.Assigned].includes(issue.statusId)
  );
}

function setResponsibleOffice(c, office) {
  c.routing = {
    officeId: office?.id || '',
    officeName: office?.name || '',
    dispatchAttempted: true,
  };
  const desks = office?.employees.filter((p) => p.role !== 'field').map((p) => p.accountId) || [];
  const separate = desks.filter((id) => id !== c.fieldOwner);
  const pool = separate.length ? separate : desks;
  if (!pool.includes(c.officeOwner))
    c.officeOwner = pool.length ? rosterMember(pool, c.issueId) : null;
}

export function dispatchReady(c, config, pickIndex, { selectedOffice, rankedCandidates } = {}) {
  let office;
  let candidates = rankedCandidates ?? config.fieldTeam;
  if (c.routing) {
    office = selectedOffice || closestOffice(config.locations || [], c.intake);
    candidates = eligibleField(office, c.intake).map((person) => person.accountId);
  }
  const previous = candidates.indexOf(c.assignmentRejection?.actor);
  if (!candidates.length) c.fieldOwner = null;
  else if (rankedCandidates)
    c.fieldOwner = candidates.find((id) => id !== c.assignmentRejection?.actor) || candidates[0];
  else if (previous >= 0) c.fieldOwner = candidates[(previous + 1) % candidates.length];
  else if (c.routing) c.fieldOwner = candidates[pickIndex(candidates.length)];
  else c.fieldOwner = rosterMember(candidates, c.issueId);
  if (c.routing) setResponsibleOffice(c, office);
  delete c.assignmentRejection;
  c.escalated = false;
  c.phase = '';
  if (!c.fieldOwner) {
    if (office) return 'No field executive covers this property at ' + office.name + '.';
    if (rankedCandidates) return 'No executive covers this territory on the current shift.';
    return 'A matching property location or field executive is required for assignment.';
  }
  c.status = 'Assigned';
  return (
    'Marked ready for processing and automatically assigned to ' +
    c.fieldOwner +
    (office ? ' · ' + office.name : '')
  );
}

export function correctRoute(c, p, config, pickIndex) {
  requireThat(
    c.status === 'New request' && beforeAcceptance(c),
    'Correct property routing before assigning the visit.',
  );
  for (const [key, normalize] of [
    ['postalCode', (v) => clean(v, 24)],
    ['territory', territoryName],
    ['coordinates', coordinates],
  ]) {
    if (p[key] !== undefined) c.intake[key] = normalize(p[key]);
  }
  const office =
    p.accountId &&
    config.locations.find((o) =>
      o.employees.some((person) => person.accountId === p.accountId && person.role !== 'field'),
    );
  if (p.accountId) {
    requireThat(office, 'Choose a current in-office or dual-role employee.');
    c.officeOwner = p.accountId;
  }
  return dispatchReady(c, config, pickIndex, { selectedOffice: office });
}

export function overrideField(c, accountId, e) {
  requireThat(beforeAcceptance(c), 'Field assignment can only change before acceptance.');
  requireThat(e.config.fieldTeam.includes(accountId), 'Choose a field or dual-role employee.');
  requireThat(c.fieldOwner !== accountId, 'Choose a different field executive.');
  const previous = c.fieldOwner;
  c.fieldOwner = accountId;
  if (!c.routing.officeId) {
    const office = e.config.locations.find((o) =>
      o.employees.some((p) => p.accountId === accountId),
    );
    setResponsibleOffice(c, office);
  }
  c.appointment = '';
  c.status = 'Assigned';
  c.phase = '';
  c.escalated = false;
  return 'Field assignment manually overridden · ' + (previous || 'Unassigned') + ' → ' + accountId;
}
