import { validate } from '@forge/manifest';
import { agentContext, handler, reportInput, reportResult, draftingTask, knowledgeAction } from '../src/index.js';

const result = await validate();
if (!result.success) {
  for (const issue of result.errors) console.error(issue.message);
  process.exitCode = 1;
} else if (
  ![agentContext, handler, reportInput, reportResult, draftingTask, knowledgeAction].every((fn) => typeof fn === 'function')
)
  throw Error('All configured Forge handlers are required.');
else console.log('Forge manifest, Custom UI resource and handler exports validated locally.');
