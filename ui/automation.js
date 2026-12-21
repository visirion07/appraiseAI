import { events, view } from '@forge/bridge';
import './automation.css';

// Standalone hosts fall back to the device's color scheme.
view.theme.enable().catch(() => {});

const form = document.querySelector('form');
const fields = ['issueKey', 'response'];
const submit = () => view.submit(Object.fromEntries(new FormData(form)));
async function configure() {
  const { extension } = await view.getContext();
  for (const key of fields) {
    const saved = extension?.data?.inputs?.[key];
    if (saved) form.elements.namedItem(key).value = saved;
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
