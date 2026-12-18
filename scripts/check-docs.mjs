import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Every Markdown document under docs/ ships publicly and must exist in both
 * Chinese and English with matching structure. Local-only archive/plan folders
 * and *.local.md drafts are not published.
 */

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const docsRoot = path.join(root, 'docs');
const failures = [];
let pairCount = 0;

const LOCAL_ONLY_DIRS = new Set(['archive', 'plan']);
const LANG_ALIASES = new Map([
  ['typescript', 'ts'],
  ['javascript', 'js'],
  ['bash', 'sh'],
  ['shell', 'sh'],
  ['zsh', 'sh'],
  ['md', 'markdown'],
  ['txt', 'text'],
  ['plaintext', 'text'],
  ['plain', 'text'],
]);

const fail = (message) => failures.push(message);

async function collect(directory, prefix = 'docs/') {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (LOCAL_ONLY_DIRS.has(entry.name)) continue;
      files.push(...await collect(path.join(directory, entry.name), `${prefix}${entry.name}/`));
    } else if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.endsWith('.local.md')) {
      files.push(`${prefix}${entry.name}`);
    }
  }
  return files;
}

function normalizeFenceLang(raw) {
  const token = raw.trim().toLowerCase().replace(/^\{\.?|\}$/g, '');
  return LANG_ALIASES.get(token) ?? token;
}

function normalizeDocTarget(url) {
  return url
    .replace(/^\.\//, '')
    .replace(/-ch\.md$/i, '.md')
    .replace(/-en\.md$/i, '.md');
}

function resolveTarget(file, target) {
  if (!target) return null;
  return path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
}

function parseDocument(file, source) {
  const lines = source.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const headings = [];
  const fences = [];
  const links = [];
  const images = [];
  let tables = 0;
  let fence = null;
  let cjk = 0;
  let textChars = 0;

  for (const rawLine of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(rawLine);
    if (fence === null) {
      if (fenceMatch) {
        const marker = fenceMatch[1];
        const info = fenceMatch[2].trim().split(/\s+/)[0] ?? '';
        fence = { char: marker[0], length: marker.length, lang: normalizeFenceLang(info) };
        continue;
      }
    } else {
      const trimmed = rawLine.trim();
      if (trimmed.length >= fence.length && [...trimmed].every((char) => char === fence.char)) {
        fences.push(fence.lang);
        fence = null;
      }
      continue;
    }

    const line = rawLine.replace(/(`+)(?:(?!\1).)*?\1/g, '');
    const heading = /^(#{1,6})\s+/.exec(line);
    if (heading) headings.push(heading[1].length);
    if (/^\s*\|?\s*:?-{3,}:?\s*\|/.test(line)) tables += 1;

    for (const match of line.matchAll(/(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const url = match[3];
      if (/^([a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(url)) continue;
      const target = url.replace(/[?#].*$/, '');
      if (!target) continue;
      if (match[1] === '!') images.push(normalizeDocTarget(target));
      else links.push({ target, resolved: resolveTarget(file, target) });
    }

    cjk += (line.match(/[\u3400-\u9fff]/g) ?? []).length;
    textChars += line.replace(/\s+/g, '').length;
  }

  if (fence !== null) fail(`${file} has an unclosed code fence.`);
  return { headings, fences, links, images, tables, cjk, textChars };
}

function differences(left, right) {
  const counts = new Map();
  for (const value of left) counts.set(value, (counts.get(value) ?? 0) + 1);
  for (const value of right) counts.set(value, (counts.get(value) ?? 0) - 1);
  return [...counts]
    .filter(([, count]) => count !== 0)
    .map(([value, count]) => `${value} (zh ${count > 0 ? count : 0} / en ${count < 0 ? -count : 0})`);
}

function checkPair(zhFile, enFile, documents) {
  pairCount += 1;
  const zh = documents.get(zhFile);
  const en = documents.get(enFile);

  const zhRatio = zh.cjk / Math.max(1, zh.textChars);
  if (zh.cjk < 20 || zhRatio < 0.05) {
    fail(`${zhFile} does not contain Chinese prose; translate the document instead of copying English.`);
  }
  const enRatio = en.cjk / Math.max(1, en.textChars);
  if (enRatio >= 0.05) {
    fail(`${enFile} contains Chinese prose where English is required.`);
  }

  if (zh.headings.join('.') !== en.headings.join('.')) {
    fail(`${zhFile} and ${enFile} have different heading level sequences (${zh.headings.join('.')} vs ${en.headings.join('.')}).`);
  }
  if (zh.fences.join(',') !== en.fences.join(',')) {
    fail(`${zhFile} and ${enFile} have different code blocks (${zh.fences.join(',') || 'none'} vs ${en.fences.join(',') || 'none'}).`);
  }
  if (zh.tables !== en.tables) {
    fail(`${zhFile} and ${enFile} have different table counts (${zh.tables} vs ${en.tables}).`);
  }

  const zhImages = [...zh.images].sort();
  const enImages = [...en.images].sort();
  if (zhImages.join('\n') !== enImages.join('\n')) {
    fail(`${zhFile} and ${enFile} have different images: ${differences(zhImages, enImages).join(', ')}.`);
  }

  const zhLinks = zh.links.map((link) => normalizeDocTarget(link.target)).sort();
  const enLinks = en.links.map((link) => normalizeDocTarget(link.target)).sort();
  if (zhLinks.join('\n') !== enLinks.join('\n')) {
    fail(`${zhFile} and ${enFile} have different relative links: ${differences(zhLinks, enLinks).join(', ')}.`);
  }

  if (!zh.links.some((link) => link.resolved === enFile)) {
    fail(`${zhFile} does not link to its English counterpart ${enFile}.`);
  }
  if (!en.links.some((link) => link.resolved === zhFile)) {
    fail(`${enFile} does not link to its Chinese counterpart ${zhFile}.`);
  }

  for (const [file, document] of [[zhFile, zh], [enFile, en]]) {
    for (const link of document.links) {
      if (!link.resolved || link.resolved.startsWith('..')) {
        fail(`${file} links outside the repository: ${link.target}.`);
      } else if (!existsSync(path.join(root, link.resolved.replace(/\/$/, '')))) {
        fail(`${file} links to missing file: ${link.target}.`);
      }
    }
  }
}

if (!existsSync(docsRoot)) {
  fail('docs/ directory is missing.');
} else {
  const markdownFiles = (await collect(docsRoot)).sort();
  if (markdownFiles.length === 0) fail('docs/ contains no Markdown documents.');
  const present = new Set(markdownFiles);
  const paired = new Set();
  const pairs = [];

  for (const file of markdownFiles) {
    if (!file.endsWith('-ch.md')) continue;
    const stem = file.slice(0, -'-ch.md'.length);
    const enSuffix = `${stem}-en.md`;
    const enBase = `${stem}.md`;
    const hasSuffix = present.has(enSuffix);
    const hasBase = present.has(enBase);
    if (hasSuffix && hasBase) {
      fail(`${file} has two English counterparts (${enSuffix} and ${enBase}); keep one naming convention.`);
      continue;
    }
    const english = hasSuffix ? enSuffix : hasBase ? enBase : null;
    if (!english) {
      fail(`${file} has no English counterpart (${enSuffix} or ${enBase}).`);
      continue;
    }
    pairs.push([file, english]);
    paired.add(file);
    paired.add(english);
  }

  for (const file of markdownFiles) {
    if (paired.has(file) || file.endsWith('-ch.md')) continue;
    if (file.endsWith('-en.md')) {
      const stem = file.slice(0, -'-en.md'.length);
      fail(`${file} has no Chinese counterpart (${stem}-ch.md).`);
      continue;
    }
    const stem = file.slice(0, -'.md'.length);
    fail(`${file} has no Chinese counterpart (${stem}-ch.md).`);
  }

  const documents = new Map();
  for (const [zhFile, enFile] of pairs) {
    for (const file of [zhFile, enFile]) {
      if (documents.has(file)) continue;
      documents.set(file, parseDocument(file, await readFile(path.join(root, file), 'utf8')));
    }
    checkPair(zhFile, enFile, documents);
  }
}

if (failures.length > 0) {
  for (const message of failures) process.stderr.write(`docs check failed: ${message}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`docs check passed: ${pairCount} bilingual document pairs under docs/.\n`);
}
