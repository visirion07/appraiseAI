import { Parser } from 'htmlparser2';

// Require an explicit date of valuation. A deadline, receipt date and inspection appointment
// can all appear in the same instruction with equally valid calendar dates.
const iso = '\\d{4}-\\d{2}-\\d{2}';
const asOf =
  '(?:valuation|apprais(?:al|e)|value|worth|price|market)\\b[^.!?;\\n]{0,90}?\\bas\\s+(?:at|of)';
const cue =
  '(?:effective(?:\\s+valuation)?\\s+date|valuation\\s+(?:effective(?:\\s+date)?|date)|effective\\s+as\\s+(?:of|at)|' +
  asOf +
  '|मूल्यांकन\\s+(?:की\\s+)?(?:तिथि|तारीख|दिनांक)|प्रभावी\\s+(?:तिथि|तारीख|दिनांक))';
const effectivePrefix = new RegExp(
  '(?:^|[^\\p{L}\\p{N}])' +
    cue +
    '\\s*(?:(?:is|of|on|the)\\s+)?[:=–—-]?\\s*(' +
    iso +
    ')(?![\\p{L}\\p{N}])',
  'giu',
);
const effectiveSuffix = new RegExp(
  '(?:^|[^\\p{L}\\p{N}])(' + iso + ')\\s+(?:is|as)\\s+(?:the\\s+)?' + cue + '(?![\\p{L}\\p{N}])',
  'giu',
);
export function mailEffectiveDate(text, value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return '';
  const source = String(text || '');
  const dates = new Set(
    [...source.matchAll(effectivePrefix), ...source.matchAll(effectiveSuffix)].map((m) => m[1]),
  );
  return dates.size === 1 && dates.has(value) ? value : '';
}

export function currentMailBody(value) {
  const result = [];
  const lines = String(value || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  for (const [i, raw] of lines.entries()) {
    const trimmed = raw.trim();
    if (
      /^(?:-{2,}\s*(?:original|forwarded) (?:message|email)|begin forwarded message:|on .+ wrote:)/i.test(
        trimmed,
      )
    )
      break;
    if (/^from\s*:/i.test(trimmed)) {
      const next = lines.slice(i + 1, i + 5).find((line) => line.trim()) || '';
      if (/^\s*(?:sent|date)\s*:/i.test(next) || /\s(?:sent|date)\s*:/i.test(trimmed)) break;
    }
    if (!/^>/.test(trimmed)) result.push(raw);
  }
  return result.join('\n').trim();
}

const blocks = new Set([
  'br',
  'p',
  'div',
  'tr',
  'li',
  'h1',
  'h2',
  'h3',
  'section',
  'article',
  'hr',
]);
const skipTags = new Set([
  'blockquote',
  'script',
  'style',
  'head',
  'template',
  'noscript',
  'svg',
  'object',
  'iframe',
]);
const quotedContainer =
  /^(?:gmail_quote(?:_container)?|gmail_extra|gmail_attr|yahoo_quoted(?:_\d+)?|moz-cite-prefix|protonmail_quote|mail-editor-reference-message-container|ms-outlook-mobile-reference-message|replyforwardbody)$/;
const outlookSeparator = /^(?:divrplyfwdmsg|replyforwardmsg|outlookmessageheader|originalmessage)$/;
function largeMessage() {
  throw Object.assign(Error('The email contains too much HTML to screen.'), { status: 413 });
}

export function currentHtmlBody(value) {
  const html = String(value || '');
  if (Buffer.byteLength(html) > 1024 * 1024) largeMessage();
  let depth = 0,
    finished = false,
    count = 0,
    result = '';
  const newline = () => {
    if (result && !result.endsWith('\n')) result += '\n';
  };
  // Preserve structure until quote boundaries are resolved. Outlook's history often begins
  // with a standalone header DIV and continues in its following siblings.
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (finished) return;
        if (++count > 20_000) largeMessage();
        if (depth) {
          depth++;
          return;
        }
        const tokens = ((attrs.id || '') + ' ' + (attrs.class || ''))
          .toLowerCase()
          .trim()
          .split(/\s+/)
          .map((t) => t.replace(/^(?:x_)+/, ''));
        if (tokens.some((t) => outlookSeparator.test(t))) {
          finished = true;
          return;
        }
        if (
          skipTags.has(name) ||
          tokens.some((t) => quotedContainer.test(t)) ||
          attrs.type?.toLowerCase() === 'cite' ||
          'hidden' in attrs ||
          attrs['aria-hidden'] === 'true' ||
          /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.style || '')
        ) {
          depth = 1;
          return;
        }
        if (blocks.has(name)) newline();
      },
      onclosetag(name) {
        if (finished) return;
        if (depth) {
          if (!--depth) newline();
          return;
        }
        if (blocks.has(name)) newline();
      },
      ontext(text) {
        if (!finished && !depth) result += text;
      },
    },
    { decodeEntities: true },
  );
  parser.end(html);
  return currentMailBody(result);
}
