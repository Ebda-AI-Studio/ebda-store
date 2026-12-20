import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const schema = JSON.parse(readFileSync(new URL('./verdict.schema.json', import.meta.url), 'utf8'));
const prompt = readFileSync(new URL('./prompt.md', import.meta.url), 'utf8');
const model = 'gpt-5.4-mini-2026-03-17';

// Responses strict mode requires closed object schemas. Keep Claude's schema unchanged.
function closeSchema(node) {
  if (node.type === 'object') {
    return {
      ...node,
      additionalProperties: false,
      properties: Object.fromEntries(Object.entries(node.properties).map(([key, value]) => [key, closeSchema(value)])),
    };
  }
  if (node.type === 'array') return { ...node, items: closeSchema(node.items) };
  return node.enum ? { type: 'string', ...node } : node;
}

const strictSchema = closeSchema(schema);

function matches(node, value) {
  switch (node.type) {
    case 'string': return typeof value === 'string' && (!node.enum || node.enum.includes(value));
    case 'integer': return Number.isSafeInteger(value) && value > 0;
    case 'array': return Array.isArray(value) && value.every(item => matches(node.items, item));
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).length === node.required.length &&
        node.required.every(key => Object.hasOwn(value, key) && matches(node.properties[key], value[key]));
    default: return false;
  }
}

function decode(response) {
  if (response?.status !== 'completed' || response.error || !Array.isArray(response.output)) {
    throw new Error('OpenAI review did not complete');
  }
  const messages = response.output.filter(item => item?.type !== 'reasoning');
  if (messages.length !== 1 || messages[0]?.type !== 'message' || messages[0].role !== 'assistant' ||
      messages[0].status !== 'completed' || !Array.isArray(messages[0].content) ||
      messages[0].content.length !== 1 || messages[0].content[0]?.type !== 'output_text' ||
      typeof messages[0].content[0].text !== 'string') {
    throw new Error('OpenAI review refused or returned unexpected output');
  }
  let verdict;
  try {
    verdict = JSON.parse(messages[0].content[0].text);
  } catch {
    throw new Error('OpenAI review did not return valid JSON');
  }
  if (!matches(strictSchema, verdict) || !verdict.summary.trim()) {
    throw new Error('OpenAI review returned an invalid verdict');
  }
  // Give review.mjs its usual envelope; only it can publish findings or decide success.
  return { structured_output: verdict };
}

export async function reviewWithOpenAI({ diff, apiKey, send = globalThis.fetch }) {
  if (!apiKey?.trim()) throw new Error('EBDA_OPENAI_REVIEW_API_KEY is not set');
  let response;
  try {
    response = await send('https://api.openai.com/v1/responses', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(480_000),
      body: JSON.stringify({
        model,
        instructions: prompt,
        input: [{ role: 'user', content: diff }],
        tools: [],
        tool_choice: 'none',
        store: false,
        truncation: 'disabled',
        max_output_tokens: 8192,
        reasoning: { effort: 'low' },
        text: { format: { type: 'json_schema', name: 'ebda_review_verdict', strict: true, schema: strictSchema } },
      }),
    });
  } catch {
    throw new Error('OpenAI review request failed or timed out');
  }
  if (!response.ok) throw new Error('OpenAI review request rejected (HTTP ' + response.status + ')');
  let envelope;
  try {
    envelope = await response.json();
  } catch {
    throw new Error('OpenAI review returned an unreadable response');
  }
  return decode(envelope);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [diffPath, outputPath] = process.argv.slice(2);
    const envelope = await reviewWithOpenAI({
      diff: readFileSync(diffPath, 'utf8'),
      apiKey: process.env.EBDA_OPENAI_REVIEW_API_KEY,
    });
    writeFileSync(outputPath, JSON.stringify(envelope), { mode: 0o600 });
  } catch (error) {
    // No API response bodies, prompts, diffs, or tokens in logs.
    console.error(error.message);
    process.exitCode = 1;
  }
}
