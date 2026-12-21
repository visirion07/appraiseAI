import { areaKey, clean, coordinates, requireThat, territoryName } from './model.js';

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
    c.casePreparation?.state === 'ready' &&
    !c.accepted &&
    ['New request', 'Assigned'].includes(c.status)
  );
}

export function canReplaceFailedAssignment(c, config, issue) {
  return (
    beforeAcceptance(c) &&
    !!c.pending?.error &&
    !c.pending.token &&
    ['routeOffice', 'assign', 'overrideField'].includes(c.pending.kind) &&
    [config.mapping['New request'], config.mapping.Assigned].includes(issue.statusId)
  );
}

export function routeOffice(c, config, pickIndex, employeeId = '') {
  const offices = config.locations || [];
  const office = employeeId
    ? offices.find((o) => o.employees.some((p) => p.accountId === employeeId && p.role !== 'field'))
    : closestOffice(offices, c.intake);
  if (employeeId) requireThat(office, 'Choose a current in-office or dual-role employee.');
  const desk = office?.employees.filter((p) => p.role !== 'field') || [];
  const keep =
    office && c.routing.officeId === office.id && desk.some((p) => p.accountId === c.officeOwner);
  if (employeeId) c.officeOwner = employeeId;
  else if (!keep) c.officeOwner = desk.length ? desk[pickIndex(desk.length)].accountId : null;
  c.routing = { officeId: office?.id || '', officeName: office?.name || '', verified: null };
  if (employeeId) return 'Office verifier manually selected at ' + office.name + ' · ' + employeeId;
  return office
    ? 'Case document routed to ' + office.name + ' for office verification · ' + c.officeOwner
    : 'Case document ready. Office routing needs a matching PIN, area or coordinates.';
}

export function correctRoute(c, p, config, pickIndex) {
  requireThat(
    c.status === 'New request' && beforeAcceptance(c) && !c.routing.verified,
    'The office assignment can only change before verification.',
  );
  for (const [key, normalize] of [
    ['postalCode', (v) => clean(v, 24)],
    ['territory', territoryName],
    ['coordinates', coordinates],
  ]) {
    if (p[key] !== undefined) c.intake[key] = normalize(p[key]);
  }
  return routeOffice(c, config, pickIndex, p.accountId);
}

export function verifyAndDispatch(c, p, e) {
  requireThat(
    c.status === 'New request' && beforeAcceptance(c) && !c.routing.verified,
    'This brief has already been verified or is still being prepared.',
  );
  const office = e.config.locations?.find((o) => o.id === c.routing.officeId);
  requireThat(
    c.officeOwner === e.actor &&
      office?.employees.some((m) => m.accountId === e.actor && m.role !== 'field'),
    'The assigned in-office employee must verify this case document.',
  );
  requireThat(p.confirm === true, 'Confirm you have verified the case document.');
  const candidates = eligibleField(office, c.intake);
  c.routing.verified = { actor: e.actor, time: e.time };
  c.brief.notes = clean(p.notes || c.intake.notes);
  if (!candidates.length)
    return 'Case document verified. No field executive covers this area at ' + office.name + '.';
  c.fieldOwner = candidates[e.pickIndex(candidates.length)].accountId;
  c.status = 'Assigned';
  c.phase = '';
  c.escalated = false;
  return (
    'Case document verified. Field inspection assigned at ' + office.name + ' · ' + c.fieldOwner
  );
}

export function overrideField(c, accountId, e) {
  requireThat(
    beforeAcceptance(c) && c.routing.verified,
    'Field assignment can only change after verification and before acceptance.',
  );
  requireThat(e.config.fieldTeam.includes(accountId), 'Choose a field or dual-role employee.');
  requireThat(c.fieldOwner !== accountId, 'Choose a different field executive.');
  const previous = c.fieldOwner;
  c.fieldOwner = accountId;
  c.appointment = '';
  c.status = 'Assigned';
  c.phase = '';
  c.escalated = false;
  return 'Field assignment manually overridden · ' + (previous || 'Unassigned') + ' → ' + accountId;
}
