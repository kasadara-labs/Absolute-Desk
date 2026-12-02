// Safe formatted text: a small Markdown subset rendered to DOM nodes with textContent only.
// Supported: paragraphs, line breaks, "- " bullet lists, "1. " numbered lists, **bold**, *italic*, `code`,
// ```code blocks```, "# " headings, and http(s)/mailto links. Anything else is shown as literal text.

const SAFE_URL = /^(https?:\/\/|mailto:)[^\s<>"']+$/i;

function inline(text: string, parent: HTMLElement): void {
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|https?:\/\/[^\s<>"')]+)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const tok = m[0];
    if (m.index! > last) parent.append(text.slice(last, m.index));
    if (tok.startsWith('**')) parent.append(Object.assign(document.createElement('strong'), { textContent: tok.slice(2, -2) }));
    else if (tok.startsWith('`')) parent.append(Object.assign(document.createElement('code'), { textContent: tok.slice(1, -1) }));
    else if (tok.startsWith('*')) parent.append(Object.assign(document.createElement('em'), { textContent: tok.slice(1, -1) }));
    else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      const href = link ? link[2]! : tok;
      const label = link ? link[1]! : tok;
      if (SAFE_URL.test(href)) {
        const a = document.createElement('a');
        a.href = href;
        a.textContent = label;
        a.rel = 'noopener noreferrer nofollow';
        a.target = '_blank';
        parent.append(a);
      } else parent.append(tok);
    }
    last = m.index! + tok.length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

export function renderMarkdown(src: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith('```')) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith('```')) buf.push(lines[i++]!);
      i++;
      const pre = document.createElement('pre');
      pre.append(Object.assign(document.createElement('code'), { textContent: buf.join('\n') }));
      frag.append(pre);
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const el = document.createElement(`h${heading[1]!.length + 2}` as 'h3');
      inline(heading[2]!, el);
      frag.append(el);
      i++;
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const list = document.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]!)) {
        const li = document.createElement('li');
        inline(lines[i]!.replace(/^\s*([-*]|\d+\.)\s+/, ''), li);
        list.append(li);
        i++;
      }
      frag.append(list);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const p = document.createElement('p');
    let first = true;
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,3}\s|```|\s*([-*]|\d+\.)\s)/.test(lines[i]!)) {
      if (!first) p.append(document.createElement('br'));
      inline(lines[i]!, p);
      first = false;
      i++;
    }
    frag.append(p);
  }
  return frag;
}
