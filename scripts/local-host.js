export const team = [
  { id: 'admin', name: 'Vikram · Firm admin' },
  { id: 'office', name: 'Riya · Office reviewer' },
  { id: 'field', name: 'Priya · Field executive' },
  { id: 'signer', name: 'Arun · Approver' },
];
import { exampleInspection } from './example.js';
export { exampleSetup, exampleLocations } from './example.js';
const previewUrl = new URL(location.href);
const initialActor = previewUrl.searchParams.get('as');
if (team.some((user) => user.id === initialActor)) {
  sessionStorage.setItem('preview-actor', initialActor);
  previewUrl.searchParams.delete('as');
  history.replaceState(null, '', previewUrl);
}
export const actor = () => sessionStorage.getItem('preview-actor') || 'admin';
export function switchActor(id) {
  sessionStorage.setItem('preview-actor', id);
  location.reload();
}
export async function call(name, payload = {}) {
  const response = await fetch('/rpc/' + name, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Preview-Actor': actor(),
      'X-Preview-Issue': new URLSearchParams(location.search).get('issue') || '',
    },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!result.ok) throw Error(result.message);
  return result.data;
}
export const createIssue = (_ws, intake) => call('nativeCreate', { summary: intake.address });
export function openPath(path) {
  window.open(path, '_blank', 'noopener,noreferrer');
}
export async function thumbnail(id) {
  const r = await fetch('/rest/api/3/attachment/content/' + id);
  if (!r.ok) throw Error('Preview unavailable.');
  return r.blob();
}
export const askAgent = null;
export const refreshIssueView = null;
export async function uploadFile(issueId, file) {
  const result = await fetch('/preview-upload/' + issueId, {
    method: 'POST',
    headers: {
      'X-Preview-Actor': actor(),
      'X-File-Name': encodeURIComponent(file.name),
      'Content-Type': file.type,
    },
    body: file,
  });
  const body = await result.json();
  if (!body.ok) throw Error(body.message);
  return body.data;
}
export async function sampleField(c, full) {
  const exhibits = await call('sampleEvidence', { issueId: c.issueId, full });
  return { form: exampleInspection(c, full), evidence: exhibits, files: exhibits };
}
export const preview = { actor, switchActor, sampleField, team };
