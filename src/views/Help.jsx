// Help & setup: the README, shown in the app. The README is the one place the setup steps are
// written; Settings links to its sections ("Setup guide") instead of keeping its own copies.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import readme from '../../README.md?raw';
import { useApp } from '../context.js';
import { cx, useCopy } from '../components/ui.jsx';

// Same anchors GitHub makes, so links inside the README work in both places.
export function slugify(text) {
  return String(text).toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
}

function build(md) {
  const tokens = marked.lexer(md);
  const toc = [];
  const seen = new Map();
  for (const t of tokens) {
    if (t.type !== 'heading') continue;
    let id = slugify(t.text.replace(/[*_`]/g, ''));
    const n = seen.get(id) || 0;
    seen.set(id, n + 1);
    if (n) id = `${id}-${n}`;
    t.id = id;
    if (t.depth >= 2 && t.depth <= 4) toc.push({ id, text: t.text.replace(/[*_`]/g, ''), depth: t.depth });
  }
  const renderer = new marked.Renderer();
  renderer.heading = function heading(tok) {
    const id = tok.id || slugify(tok.text);
    return `<h${tok.depth} id="${id}">${this.parser.parseInline(tok.tokens)}</h${tok.depth}>\n`;
  };
  renderer.code = function code(tok) {
    const esc = String(tok.text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<div class="code"><pre><code>${esc}</code></pre><button type="button" class="copy-code" aria-label="Copy">Copy</button></div>\n`;
  };
  const html = marked.parser(tokens, { renderer, gfm: true });
  return { html, toc };
}

export function Help({ anchor }) {
  const { host, session } = useApp();
  const version = session?.info?.version;
  const copy = useCopy();
  const body = useRef(null);
  const { html, toc } = useMemo(() => build(readme), []);
  const [current, setCurrent] = useState(anchor || null);

  const go = (id, smooth = true) => {
    const el = body.current && body.current.querySelector(`#${CSS.escape(id)}`);
    if (!el) return;
    el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    setCurrent(id);
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); // eslint-disable-line no-void
  };
  useEffect(() => { if (anchor) go(anchor, false); else document.querySelector('.main')?.scrollTo(0, 0); }, [anchor]); // eslint-disable-line

  const onClick = (e) => {
    const btn = e.target.closest('.copy-code');
    if (btn) { copy(btn.parentElement.querySelector('code').textContent, 'Copied'); return; }
    const a = e.target.closest('a');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    e.preventDefault();
    if (href.startsWith('#')) go(decodeURIComponent(href.slice(1)));
    else if (/^https?:/i.test(href)) host.openUrl(href);
  };

  return (
    <div className="page help-page">
      <header className="page-head"><h1>Help &amp; setup</h1>{version && <span className="muted">KBSP Studio version {version}</span>}</header>
      <div className="help-layout">
        <nav className="help-toc" aria-label="Contents">
          {toc.map((h) => (
            <a key={h.id} href={`#${h.id}`} className={cx(`toc-${h.depth}`, current === h.id && 'active')}
              onClick={(e) => { e.preventDefault(); go(h.id); }}>{h.text}</a>
          ))}
        </nav>
        {/* The README is part of the app (not user content), so its HTML is trusted. */}
        <article ref={body} className="help-body" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>
  );
}

// "Setup guide →" link to a section of Help & setup.
export function GuideLink({ anchor, children = 'Setup guide' }) {
  const { navigate } = useApp();
  return <button type="button" className="link guide-link" onClick={() => navigate('help', null, { anchor })}>{children} →</button>;
}
