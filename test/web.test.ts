import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPublicUrl } from '../src/providers/web/safe-fetch.ts';
import { parseDuckDuckGo, parseWikipedia } from '../src/providers/web/search.ts';
import { readableText } from '../src/providers/web/html.ts';
import { toolsFor } from '../src/agent/tools.ts';

test('assertPublicUrl refuse le Mac et le réseau local', async () => {
  for (const url of [
    'http://127.0.0.1:7859', 'http://localhost:11434', 'http://192.168.1.1', 'http://10.0.0.2', 'http://172.20.0.1',
    'http://169.254.169.254/latest', 'http://[::1]/', 'http://[fd00::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://nas.local', 'file:///etc/passwd', 'ftp://example.com', 'pas une adresse',
  ]) {
    await assert.rejects(assertPublicUrl(url), Error, url);
  }
});

test('assertPublicUrl accepte une adresse IP publique', async () => {
  const url = await assertPublicUrl('https://93.184.215.14/page');
  assert.equal(url.hostname, '93.184.215.14');
});

test('parseDuckDuckGo : décode les redirections et ignore les publicités', () => {
  const html = `
    <div class="result results_links"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Pub</a></div>
    <div class="result results_links"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ffr.wikipedia.org%2Fwiki%2FPont_du_Gard&amp;rut=x">Pont du <b>Gard</b></a>
      <a class="result__snippet" href="#">Aqueduc romain &amp; pont</a></div>
    <div class="result results_links"><a class="result__a" href="https://example.org/b">B</a></div>`;
  const results = parseDuckDuckGo(html, 5);
  assert.deepEqual(results[0], { title: 'Pont du Gard', url: 'https://fr.wikipedia.org/wiki/Pont_du_Gard', snippet: 'Aqueduc romain & pont' });
  assert.equal(results.length, 2);
  assert.equal(parseDuckDuckGo(html, 1).length, 1);
});

test('readableText garde le contenu et jette scripts et menus', () => {
  const { title, text } = readableText('<html><head><title>Titre</title><script>alert(1)</script></head><body><nav>Menu</nav><main><p>Le texte.</p></main></body></html>');
  assert.equal(title, 'Titre');
  assert.match(text, /Le texte\./);
  assert.doesNotMatch(text, /alert|Menu/);
});

test('sans navigation web, l’agent ne voit pas les outils web', () => {
  const names = (web: boolean) => toolsFor(web).map((t) => t.function.name);
  assert.ok(names(true).includes('web_search'));
  assert.ok(!names(false).includes('web_search'));
  assert.ok(!names(false).includes('read_web_page'));
  assert.ok(names(false).includes('generate_video'));
});

test('parseWikipedia : adresse de l’article et extrait sans balises', () => {
  const data = { query: { search: [{ title: 'Pont du Gard', snippet: 'Le <span class="searchmatch">pont</span> romain &amp; aqueduc' }] } };
  assert.deepEqual(parseWikipedia(data, 'fr'), [
    { title: 'Pont du Gard', url: 'https://fr.wikipedia.org/wiki/Pont_du_Gard', snippet: 'Le pont romain & aqueduc' },
  ]);
  assert.deepEqual(parseWikipedia({}, 'fr'), []);
});
