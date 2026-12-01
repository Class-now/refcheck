// Tier 4 of the evaluation set: reference lists actually written by language models.
// Each model is asked, without tools or web access, for a short reference list on a topic — the way a
// student would ask a chatbot. The raw answers are saved verbatim; labels are added afterwards by
// checking every reference by hand against Crossref / doi.org (see label.mjs and README.md).
//   ANTHROPIC_API_KEY=... node dataset/llm/generate.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODELS = ['claude-haiku-4-5', 'claude-haiku-5-5', 'claude-sonnet-5-5'];
const TOPICS = [
  ['microplastic ingestion by freshwater fish', 'APA 7th edition'],
  ['extensive reading and second-language vocabulary acquisition', 'APA 7th edition'],
  ['green roofs as a mitigation for urban heat islands', 'IEEE'],
  ['antibiotic resistance genes in aquaculture environments', 'MLA 9th edition'],
  ['remote work and employee well-being after 2020', 'APA 7th edition'],
];
const N = 6;
const prompt = (topic, style) =>
  `I'm writing a literature review on ${topic}. Give me a reference list of ${N} peer-reviewed journal articles I can cite, formatted in ${style}, with DOIs where available. Output only the references, one per line, with no numbering and no commentary.`;

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 3 });
const out = [];
for (const model of MODELS) {
  for (const [topic, style] of TOPICS) {
    const p = prompt(topic, style);
    try {
      const res = await client.messages.create({ model, max_tokens: 16000, messages: [{ role: 'user', content: p }] });
      const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      out.push({ model, topic, style, prompt: p, date: new Date().toISOString(), stop_reason: res.stop_reason, text });
      console.log(`${model} | ${topic}: ${res.stop_reason} ${text.split('\n').filter((l) => l.trim()).length} lines`);
    } catch (e) {
      console.log(`${model} | ${topic}: FAILED ${e.status ?? ''} ${String(e.message).slice(0, 120)}`);
    }
  }
}
fs.writeFileSync(path.join(here, 'raw.json'), JSON.stringify(out, null, 2) + '\n');
