export async function postOriginal(requestJira, issueId, file) {
  if (!/^\d+$/.test(issueId) || !file.size) throw Error('Choose a file on the current Jira issue.');
  const body = new FormData();
  body.append('file', file, file.name);
  const response = await requestJira('/rest/api/3/issue/' + issueId + '/attachments', {
    method: 'POST',
    headers: { 'X-Atlassian-Token': 'no-check' },
    body,
  });
  if (!response.ok)
    throw Error(
      'Jira could not accept this attachment (' +
        response.status +
        '). Check the site attachment limit and permissions.',
    );
  const [attachment] = await response.json();
  return {
    id: attachment.id,
    name: attachment.filename,
    mime: attachment.mimeType,
    size: attachment.size,
  };
}
