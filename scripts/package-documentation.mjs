import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

// Check installed files, not just a checkout: npm's files filter can remove a
// whole pair while both links still resolve in the repository.
export function verifyPackageDocumentation(root) {
  const read = name => readFileSync(join(root, name), 'utf8');
  const { version } = JSON.parse(read('package.json'));
  const pages = new Set(readdirSync(join(root, 'docs'), { recursive: true })
    .filter(file => file.endsWith('.md')).map(file => file.replaceAll('\\', '/')));
  const links = file => [...read('docs/' + file).matchAll(/\[[^\]]*\]\((?!https?:|#|mailto:)([^#)\s]+\.md)(?:#[^)]*)?\)/g)]
    .map(([, target]) => posix.normalize(posix.join(posix.dirname(file), target)));
  const navigation = { en: 'README.md', ch: 'README-ch.md' };
  const entries = {};
  for (const [lang, index] of Object.entries(navigation)) {
    const list = links(index).filter(link => !link.startsWith('../'));
    entries[lang] = new Set(list);
    assert.ok(entries[lang].has('releases/release-' + version + '-' + lang + '.md'), index + ': missing release');
    for (const link of list) assert.ok(pages.has(link), index + ': missing ' + link);
    const rootReadme = read(index);
    assert.ok(rootReadme.includes('docs/releases/release-' + version + '-' + lang + '.md'), index + ': stale release');
  }
  for (const file of pages) {
    const match = file === navigation.ch ? null : /^(.+)-(en|ch)\.md$/.exec(file);
    const lang = match?.[2] ?? (file === navigation.en ? 'en' : file === navigation.ch ? 'ch' : null);
    assert.ok(lang, file + ': expected a language suffix');
    const other = lang === 'en' ? 'ch' : 'en';
    const counterpart = match ? match[1] + '-' + other + '.md' : navigation[other];
    assert.ok(pages.has(counterpart), file + ': missing ' + counterpart);
    assert.ok(links(file).includes(counterpart), file + ': missing link to ' + counterpart);
    if (match) assert.ok(entries[lang].has(file), file + ': missing from ' + navigation[lang]);
  }
  for (const [en, ch] of [['README.md', 'README-ch.md'], ['CHANGELOG.md', 'CHANGELOG-ch.md']]) {
    assert.ok(read(en).includes('](' + ch + ')') && read(ch).includes('](' + en + ')'), en + ': missing language switch');
  }
  assert.equal(read('README-en.md'), read('README.md'), 'English README alias drifted');
  console.log('Verified ' + pages.size / 2 + ' installed bilingual documentation pairs and both indices.');
}
