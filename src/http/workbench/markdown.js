// Minimal, dependency-free Markdown renderer for the workbench preview.
// Safety: raw HTML is escaped; links are scheme-checked; .md links resolve
// against the loaded concept list (missing pages become create affordances).

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeAttr(value) {
  return escapeHtml(value).replace(/\n/g, " ");
}

function emphasize(escaped) {
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^\w_])_([^_\n]+)_/g, "$1<em>$2</em>");
}

function safeLink(target) {
  const t = String(target || "").trim();
  if (!t) return false;
  if (/^(https?:|mailto:|tel:)/i.test(t)) return true;
  if (t.startsWith("#") || t.startsWith("/") || t.startsWith("./") || t.startsWith("../")) return true;
  if (/^[\w.-]+\.md(#.*)?$/i.test(t)) return true;
  return false;
}

function safeImage(src) {
  const s = String(src || "").trim();
  return /^(https?:|data:image\/|\/|\.\/|\.\.\/)/i.test(s);
}

function resolveInternal(target, resolveLink) {
  const clean = String(target).split("#")[0].split("?")[0];
  if (!/\.md$/i.test(clean)) return null;
  const id = clean.replace(/^\.?\//, "").replace(/\.md$/i, "");
  if (typeof resolveLink === "function") {
    try {
      const res = resolveLink(clean);
      if (res) return res;
    } catch {
      /* fall through */
    }
  }
  return { exists: false, id, title: id };
}

function inline(raw, resolveLink) {
  const tokens = [];
  const stash = (html) => {
    tokens.push(html);
    return `\u0000${tokens.length - 1}\u0000`;
  };
  let text = String(raw ?? "");

  // Inline code
  text = text.replace(/`([^`\n]+)`/g, (_m, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // Images
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_m, alt, src) => {
    if (!safeImage(src)) return alt;
    return stash(`<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" loading="lazy" />`);
  });

  // Links
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_m, label, target, title) => {
    const labelHtml = emphasize(escapeHtml(label));
    if (target.startsWith("#")) {
      return stash(`<a href="${escapeAttr(target)}">${labelHtml}</a>`);
    }
    if (safeLink(target)) {
      const internal = resolveInternal(target, resolveLink);
      if (internal) {
        if (internal.exists) {
          return stash(
            `<a href="#/pages?page=${encodeURIComponent(internal.id)}" class="md-page-link" data-page-id="${escapeAttr(internal.id)}" title="${escapeAttr(internal.title || internal.id)}">${labelHtml}</a>`,
          );
        }
        return stash(
          `<a href="#/pages?page=${encodeURIComponent(internal.id)}" class="missing-link" data-create-page="${escapeAttr(internal.id)}" title="页面不存在：${escapeAttr(internal.id)}（点击创建）">${labelHtml}</a>`,
        );
      }
      const isExternal = /^https?:/i.test(target);
      return stash(
        `<a href="${escapeAttr(target)}"${isExternal ? ' target="_blank" rel="noopener noreferrer"' : ""}${title ? ` title="${escapeAttr(title)}"` : ""}>${labelHtml}</a>`,
      );
    }
    return labelHtml;
  });

  // Bare URLs (escaped later)
  const urlTokens = [];
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s<>"\u0000]+)/g, (m, lead, url) => {
    let clean = url;
    let trail = "";
    while (/[.,;:!?，。；：！？]$/.test(clean)) {
      trail = clean.slice(-1) + trail;
      clean = clean.slice(0, -1);
    }
    if (clean.endsWith(")") && !clean.includes("(")) {
      trail = ")" + trail;
      clean = clean.slice(0, -1);
    }
    urlTokens.push(`<a href="${escapeAttr(clean)}" target="_blank" rel="noopener noreferrer">${escapeHtml(clean)}</a>`);
    return `${lead}\u0000u${urlTokens.length - 1}\u0000${trail}`;
  });

  text = escapeHtml(text);
  text = emphasize(text);
  text = text
    .replace(/\u0000(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] ?? "")
    .replace(/\u0000u(\d+)\u0000/g, (_m, idx) => urlTokens[Number(idx)] ?? "");
  return text;
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function isListLine(line) {
  return /^(\s*)([-*+]|\d+[.)])\s+/.test(line);
}

function isBlockStart(lines, i) {
  const line = lines[i];
  if (/^\s*$/.test(line)) return true;
  if (/^#{1,6}\s+/.test(line)) return true;
  if (/^\s*(```|~~~)/.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) return true;
  if (isListLine(line)) return true;
  if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) return true;
  return false;
}

export function renderMarkdown(md, options = {}) {
  const { resolveLink } = options;
  const lines = String(md ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    // Fenced code
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)\s*$/);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2] || "";
      const buf = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${marker}\\s*$`).test(lines[i])) {
        buf.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push(
        `<pre><code${lang ? ` class="lang-${escapeAttr(lang)}"` : ""}>${escapeHtml(buf.join("\n"))}</code></pre>`,
      );
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      out.push(`<h${level}>${inline(heading[2].replace(/\s+#+\s*$/, ""), resolveLink)}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${renderMarkdown(buf.join("\n"), options)}</blockquote>`);
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const headHtml = headers.map((h) => `<th>${inline(h, resolveLink)}</th>`).join("");
      const bodyHtml = rows
        .map((cells) => `<tr>${headers.map((_h, idx) => `<td>${inline(cells[idx] ?? "", resolveLink)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`);
      continue;
    }

    // Lists
    if (isListLine(line)) {
      const items = [];
      const first = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      const ordered = /\d/.test(first[2]);
      const baseIndent = first[1].length;
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (!m) break;
        if (m[1].length < baseIndent) break;
        if (m[1].length > baseIndent) {
          // Stash nested item as a simple indented line on the previous item.
          if (items.length) items[items.length - 1].continuation.push(m[3]);
          i += 1;
          continue;
        }
        if (/\d/.test(m[2]) !== ordered) break;
        items.push({ text: m[3], continuation: [] });
        i += 1;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !isListLine(lines[i])) {
          items[items.length - 1].continuation.push(lines[i].trim());
          i += 1;
        }
      }
      const tag = ordered ? "ol" : "ul";
      const itemHtml = items
        .map((item) => {
          let text = item.text;
          let prefix = "";
          const task = text.match(/^\[([ xX])\]\s+(.*)$/);
          if (task) prefix = task[1].toLowerCase() === "x" ? "☑ " : "☐ ";
          const sub = item.continuation.length
            ? `<br /><span class="muted">${inline(item.continuation.join(" "), resolveLink)}</span>`
            : "";
          return `<li>${prefix}${inline(text, resolveLink)}${sub}</li>`;
        })
        .join("");
      out.push(`<${tag}>${itemHtml}</${tag}>`);
      continue;
    }

    // Paragraph
    const para = [line];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      para.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${inline(para.join("\n"), resolveLink).replace(/\n/g, "<br />")}</p>`);
  }

  return out.join("\n");
}

// Extract markdown links for the relation panel.
export function extractLinks(md) {
  const out = [];
  const regex = /(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = regex.exec(String(md ?? ""))) !== null) {
    if (m[1] === "!") continue;
    const rawTarget = m[3];
    const target = rawTarget.split("#")[0].split("?")[0];
    const isMd = /\.md$/i.test(target);
    out.push({
      label: m[2] || rawTarget,
      rawTarget,
      target,
      internal: isMd,
      id: isMd ? target.replace(/^\.?\//, "").replace(/\.md$/i, "") : null,
    });
  }
  return out;
}