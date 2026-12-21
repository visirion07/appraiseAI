import { STAGES, PHOTOS } from '../src/model.js';
import { DRAFT_LABEL } from '../src/report.js';
import { caseIntakePage, casePageSize } from '../src/request-identity.js';
export const team = [
  { id: 'admin', name: 'Vikram · Firm admin' },
  { id: 'office', name: 'Riya · Office reviewer' },
  { id: 'field', name: 'Priya · Field executive' },
  { id: 'signer', name: 'Arun · Approver' },
];
const document = (lines) => ({
  type: 'doc',
  version: 1,
  content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});
export function fixture() {
  const records = new Map(),
    files = new Map(),
    issues = new Map(),
    pages = new Map();
  let count = 23,
    attachmentCount = 0;
  const store = {
    previewCache: new Map(),
    async read(k) {
      return structuredClone(records.get(k));
    },
    async caseIntakes(projectId, after = '') {
      const keys = [...records.keys()]
        .filter((k) => k.startsWith('case:' + projectId + ':') && k > after)
        .sort();
      const page = keys.slice(0, casePageSize).map((key) => ({ key, value: records.get(key) }));
      return structuredClone(caseIntakePage(projectId, after, page, keys.length > casePageSize));
    },
    async commitRequestClaims(writes, enrollment) {
      if (
        writes.some((w) => (records.get(w.key)?.revision || 0) !== w.expected) ||
        (enrollment && records.has(enrollment.key))
      )
        return false;
      const updates = writes
        .filter((w) => !w.checkOnly)
        .map((w) => [w.key, { revision: w.expected + 1, data: structuredClone(w.data) }]);
      if (enrollment)
        updates.push([enrollment.key, { revision: 1, data: structuredClone(enrollment.data) }]);
      for (const [k, v] of updates) records.set(k, v);
      return true;
    },
    async file(k) {
      return files.get(k);
    },
    async write(k, v, data, artifact, _consumedInbox, checks = []) {
      if ((records.get(k)?.revision || 0) !== v ||
          checks.some((check) => (records.get(check.key)?.revision || 0) !== check.expected))
        throw Error('Another update arrived. Refresh before saving.');
      records.set(k, { revision: v + 1, data: structuredClone(data) });
      if (artifact) files.set(artifact.key, artifact.base64);
    },
  };
  const types = [
    {
      id: '10',
      name: 'Valuation task',
      subtask: false,
      statuses: STAGES.map((name, i) => ({
        id: String(i + 1),
        name,
        statusCategory: { key: i === 0 ? 'new' : i === 7 ? 'done' : 'indeterminate' },
      })),
    },
    { id: '11', name: 'Subtask', subtask: true, statuses: [] },
  ];
  function createIssue(summary = '', id = String(++count)) {
    const row = {
      id,
      key: 'VAL-' + id,
      projectId: '20',
      typeId: '10',
      statusId: '1',
      statusName: STAGES[0],
      summary,
      assignee: 'office',
      labels: [],
      due: '',
      updated: 'v1',
      description: null,
      attachments: [],
      subtasks: [],
    };
    issues.set(id, row);
    return row;
  }
  const history = createIssue('Historical residential survey', '19');
  history.description = document([
    'Property ID: Jaipur / Plot 42',
    'Area type: Built-up area',
    'Area: 1320',
    'Unit: sq ft',
    'Measurement basis: Physical measurement',
  ]);
  function issue(id) {
    const row = issues.get(String(id).replace(/^VAL-/, ''));
    if (!row) throw Error('Jira issue unavailable');
    return row;
  }
  function attach(row, name, mime, base64 = '') {
    const id = String(++attachmentCount);
    const file = { id, name, mime, size: base64.length };
    row.attachments.push(file);
    files.set('attachment:' + id, { ...file, base64 });
    return file;
  }
  function api(actor) {
    return {
      async permissions() {
        return { admin: actor === 'admin', browse: true, edit: true };
      },
      async types() {
        return types;
      },
      async people(_project, q) {
        return team.filter((u) => u.name.toLowerCase().includes(q.toLowerCase()));
      },
      async savedPeople(ids) {
        return team.filter((u) => ids.includes(u.id));
      },
      async issue(id) {
        return structuredClone(issue(id));
      },
      async search() {
        return {
          issues: [...issues.values()].filter((i) => i.labels.includes('appraise-ai')).reverse(),
          cursor: '',
        };
      },
      async page(id) {
        if (pages.has(id)) return structuredClone(pages.get(id));
        if (!['901', '902'].includes(id)) throw Error('Page unavailable');
        return {
          id,
          title: id === '901' ? 'Northstar inspection SOP' : 'Meridian evidence guidelines',
          version: { number: 1 },
          body: {
            atlas_doc_format: {
              value: JSON.stringify(
                document(
                  id === '901'
                    ? ['Verify identity, boundaries and access. Record every observed deviation.']
                    : [
                        'Residential inspections require the interior and exterior exhibits.',
                        'Required photo [Independent house, Apartment]: Bedroom',
                        'Required photo [Independent house, Apartment]: Living room',
                      ],
                ),
              ),
            },
          },
        };
      },
      async workload(id) {
        return {
          titles: [...issues.values()].filter((i) => i.assignee === id).map((i) => i.summary),
          more: false,
        };
      },
      async align(i, job, c) {
        const row = issue(i.id);
        const labels = new Set(row.labels);
        labels.add('appraise-ai');
        if (c.reportRequest?.state === 'waiting' || c.casePreparation?.state === 'waiting')
          labels.add(DRAFT_LABEL);
        else labels.delete(DRAFT_LABEL);
        Object.assign(row, {
          assignee: job.owner,
          assigneeName: team.find((a) => a.id === job.owner)?.name,
          statusId: job.statusId,
          statusName: STAGES[Number(job.statusId) - 1],
          due: c.intake.due,
          labels: [...labels],
        });
      },
      async clearDraftLabel(id) {
        const row = issue(id);
        row.labels = row.labels.filter((label) => label !== DRAFT_LABEL);
      },
      async siteUrl() {
        return 'https://example.atlassian.net';
      },
      async reportImage(id) {
        const f = files.get('attachment:' + id);
        if (!f?.base64) throw Error('Missing exhibit.');
        return 'data:' + f.mime + ';base64,' + f.base64;
      },
      async findCorrection(parent, n) {
        return [...issues.values()].find((i) => i.parentId === parent.id && i.number === n);
      },
      async createCorrection(parent, t, owner, type) {
        const row = createIssue('Correction ' + t.number);
        Object.assign(row, {
          parentId: parent.id,
          number: t.number,
          assignee: owner,
          typeId: type,
        });
        return row;
      },
      async finishCorrection(parent, t) {
        const row = issue(t.key);
        if (row.parentId !== parent.id) throw Error('Invalid subtask');
        row.done = true;
      },
      async upload(i, file) {
        return attach(issue(i.id), file.name, file.mime, file.base64);
      },
    };
  }
  function sampleEvidence(id, full) {
    const row = issue(id);
    return PHOTOS.filter((p) => full || !['Living room', 'Bedroom'].includes(p)).map((category) => {
      const name = 'Fictional exhibit - ' + category.replaceAll('/', '-') + '.png';
      const file =
        row.attachments.find((f) => f.name === name) ||
        attach(
          row,
          name,
          'image/png',
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMIcAAAAASUVORK5CYII=',
        );
      return { ...file, category, caption: 'Synthetic test exhibit' };
    });
  }
  return { api, store, createIssue, sampleEvidence, issues, files, pages };
}
