export const exampleSetup = {
  firm: 'Northstar Property Valuations',
  bank: 'Meridian Bank',
  sopPage: '901',
  bankPage: '902',
  fieldTeam: ['field'],
  offices: ['office'],
  reviewers: ['office'],
  approvers: ['signer'],
};
export const exampleLocations = [{
  id: 'jaipur', name: 'Jaipur', areas: ['Jaipur'], coordinates: '26.91, 75.79',
  employees: [
    { accountId: 'office', role: 'office', areas: [] },
    { accountId: 'field', role: 'field', areas: ['Jaipur', '302021'] },
  ],
}];
export function exampleInspection(c, full) {
  return {
    access: 'Full access',
    present: 'Owner, present at inspection',
    actualAddress: c.intake.address,
    verified: true,
    occupancy: 'Owner occupied',
    limitations: 'Full access',
    plotNo: '42',
    use: 'Residential',
    road: '30 ft public road',
    utilities: 'Water and electricity',
    north: 'Plot 43',
    south: 'Public road',
    east: 'Plot 44',
    west: 'Plot 41',
    unit: 'sq ft',
    plotLength: '40',
    plotWidth: '30',
    area: '1450',
    basis: 'Physical measurement',
    structure: 'RCC',
    floors: '2',
    year: '2015',
    condition: 'Good',
    floorSchedule: 'Ground 800 sq ft; first 650 sq ft',
    deviations: 'First-floor extension observed',
    documents: 'Deed and sanctioned plan inspected.',
    notes: 'Minor cosmetic wear observed.',
    response: full
      ? 'Interior photographs added and extension measured.'
      : 'Living room and bedroom photographs pending.',
  };
}
