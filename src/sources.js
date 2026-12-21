import { required, clean } from './model.js';

export function paragraphs(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(paragraphs);
  if (node.type === 'text') return [node.text || ''];
  if (node.type === 'hardBreak') return ['\n'];
  const parts = (node.content || []).flatMap(paragraphs);
  return ['paragraph', 'heading', 'codeBlock'].includes(node.type)
    ? parts.join('').split('\n')
    : parts;
}
export function readPage(page, role, propertyType) {
  const raw = page.body?.atlas_doc_format?.value;
  const content = paragraphs(typeof raw === 'string' ? JSON.parse(raw) : raw)
    .map((s) => s.trim())
    .filter(Boolean);
  required(content.length ? 'yes' : '', 'a readable Confluence page body');
  const photos = [
    ...new Set(
      content.flatMap((line) => {
        const rule = line.match(/^Required photo(?:\s*\[([^\]]+)\])?\s*:\s*(.+)$/i);
        if (!rule) return [];
        if (
          rule[1] &&
          propertyType &&
          !rule[1].split(',').some((t) => t.trim().toLowerCase() === propertyType.toLowerCase())
        )
          return [];
        return [clean(rule[2], 100)];
      }),
    ),
  ];
  return {
    role,
    source: {
      kind: 'Confluence',
      label: page.title,
      version: page.version.number,
      href: '/wiki/pages/viewpage.action?pageId=' + page.id,
    },
    photos,
    excerpt: content.join('\n').slice(0, 1800),
  };
}
export function readHistory(issue, prior) {
  const v = prior?.data?.submissions.find((s) => s.version === prior.data.accepted);
  if (v)
    return {
      key: issue.key,
      version: 'inspection-' + v.version,
      propertyId: prior.data.intake.propertyId,
      areaKind: prior.data.brief.areaKind,
      area: v.form.area,
      unit: v.form.unit,
      basis: v.form.basis,
    };
  const fields = {};
  for (const line of paragraphs(issue.description)) {
    const match = line.match(/^(Property ID|Area type|Area|Unit|Measurement basis)\s*:\s*(.+)$/i);
    if (match) fields[match[1].toLowerCase()] = match[2].trim();
  }
  return {
    key: issue.key,
    version: issue.updated,
    propertyId: fields['property id'] || '',
    areaKind: fields['area type'] || '',
    area: fields.area || '',
    unit: fields.unit || '',
    basis: fields['measurement basis'] || '',
  };
}
export function readGuidancePages(brief, api) {
  return Promise.all(
    ['sop', 'bank']
      .filter((role) => brief[role + 'Page'])
      .map(async (role) => {
        try {
          return readPage(await api.page(brief[role + 'Page']), role, brief.propertyType);
        } catch {
          return { role, unavailable: true };
        }
      }),
  );
}
export async function readSources(brief, api, store, canUseHistoricalCase = () => false) {
  const pages = await readGuidancePages(brief, api);
  let history = null;
  if (brief.historyKey) {
    try {
      const issue = await api.issue(brief.historyKey);
      const prior = await store.read('case:' + issue.projectId + ':' + issue.id);
      history = readHistory(
        issue,
        prior && (await canUseHistoricalCase(prior.data, issue)) ? prior : null,
      );
    } catch {
      history = { unavailable: true };
    }
  }
  return { pages, history };
}
