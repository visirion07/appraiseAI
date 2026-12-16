import { events, view } from '@forge/bridge';

const form = document.querySelector('form');
const submit = () => view.submit(Object.fromEntries(new FormData(form)));
async function configure() {
  const { moduleKey, extension } = await view.getContext();
  const template = document.getElementById(moduleKey);
  if (template instanceof HTMLTemplateElement)
    form.replaceChildren(template.content.cloneNode(true));
  for (const input of form.elements) {
    const saved = extension?.data?.inputs?.[input.name];
    if (typeof saved === 'string') input.value = saved;
  }
  form.addEventListener('input', submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  await events.on('AUTOMATION_ACTION_SUBMIT', submit);
  await submit();
}
configure().catch((error) => {
  form.append(document.createTextNode(error.message));
});
