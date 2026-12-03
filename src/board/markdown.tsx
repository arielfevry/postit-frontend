import type { ReactNode } from 'react';

/*
 * A Markdown renderer for notes. It builds React elements directly (no
 * innerHTML), so note text can never inject HTML or scripts.
 *
 * Blocks:  # headings, paragraphs (single newlines are kept as line breaks),
 *          - / * / + and 1. lists (nested by indenting), - [ ] / - [x] tasks,
 *          > quotes, ``` code blocks, --- dividers
 * Inline:  **bold** __bold__ *italic* _italic_ ~~strike~~ ==highlight== `code`
 *          [text](https://...) and bare https:// links, \escapes
 */

interface Line {
  text: string;
  /** index of this line in the original text, so task checkboxes can be toggled */
  no: number;
}

interface ListItem {
  indent: number;
  ordered: boolean;
  start: number;
  text: string;
  no: number;
  task: boolean | null;
}

type ToggleTask = (lineNo: number) => void;

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s{0,3}(```|~~~)/;
const QUOTE = /^\s{0,3}>\s?/;
const LIST_ITEM = /^(\s*)([-*+]|(\d{1,9})[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;

const startsBlock = (text: string) =>
  HEADING.test(text) || HR.test(text) || FENCE.test(text) || QUOTE.test(text) || LIST_ITEM.test(text);

/* ------------------------------------------------------------------ */
/*  Inline                                                             */
/* ------------------------------------------------------------------ */

const SAFE_URL = /^(https?:\/\/|mailto:)/i;
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/** Stops a click on a link/checkbox from also dragging or selecting the note. */
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

function link(href: string, children: ReactNode, key: string) {
  return (
    <a key={key} href={href} target="_blank" rel="noreferrer noopener" onPointerDown={stop} onDoubleClick={stop}>
      {children}
    </a>
  );
}

const DELIMITED: { open: string; re: RegExp; tag: 'strong' | 'em' | 'del' | 'mark'; word?: boolean }[] = [
  { open: '**', re: /^\*\*(?=\S)([\s\S]*?\S)\*\*/, tag: 'strong' },
  { open: '__', re: /^__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}])/u, tag: 'strong', word: true },
  { open: '~~', re: /^~~(?=\S)([\s\S]*?\S)~~/, tag: 'del' },
  { open: '==', re: /^==(?=\S)([\s\S]*?\S)==/, tag: 'mark' },
  { open: '*', re: /^\*(?=\S)([\s\S]*?\S)\*/, tag: 'em' },
  { open: '_', re: /^_(?=\S)([\s\S]*?\S)_(?![\p{L}\p{N}])/u, tag: 'em', word: true },
];

export function renderInline(text: string, keyPrefix = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let buffer = '';
  let i = 0;
  const flush = () => {
    if (buffer) out.push(buffer);
    buffer = '';
  };
  const key = () => `${keyPrefix}-${out.length}`;

  while (i < text.length) {
    const rest = text.slice(i);
    const prev = text[i - 1];
    let m: RegExpMatchArray | null;

    // \* -> literal *
    if (rest[0] === '\\' && /^\\[\\`*_{}[\]()#+\-.!~=>|]/.test(rest)) {
      buffer += rest[1];
      i += 2;
      continue;
    }
    // `code`
    if ((m = rest.match(/^(`+)([\s\S]*?[^`])\1(?!`)/))) {
      flush();
      out.push(<code key={key()}>{m[2].trim() || m[2]}</code>);
      i += m[0].length;
      continue;
    }
    // [label](url)
    // (one level of parentheses is allowed in the address, e.g. Wikipedia links)
    if ((m = rest.match(/^\[([^\]]+)\]\(\s*<?((?:[^()\s<>]|\([^()\s<>]*\))+)>?\s*\)/))) {
      if (SAFE_URL.test(m[2])) {
        flush();
        out.push(link(m[2], renderInline(m[1], key()), key()));
      } else {
        buffer += m[1]; // unsafe scheme (javascript: etc.): show the label only
      }
      i += m[0].length;
      continue;
    }
    // bare https://... link
    if (!isWordChar(prev) && (m = rest.match(/^https?:\/\/[^\s<]*[^\s<.,:;"')\]!?*_~]/))) {
      flush();
      out.push(link(m[0], m[0], key()));
      i += m[0].length;
      continue;
    }
    // **bold**, *italic*, ~~strike~~, ==highlight== ...
    const d = DELIMITED.find((x) => rest.startsWith(x.open) && !(x.word && isWordChar(prev)) && x.re.test(rest));
    if (d && (m = rest.match(d.re))) {
      flush();
      const Tag = d.tag;
      out.push(<Tag key={key()}>{renderInline(m[1], key())}</Tag>);
      i += m[0].length;
      continue;
    }
    buffer += rest[0];
    i += 1;
  }
  flush();
  return out;
}

/** Paragraph/heading text: inline Markdown with single newlines kept as <br>. */
function renderLines(lines: string[], keyPrefix: string): ReactNode[] {
  return lines.flatMap((l, n) => {
    const parts = renderInline(l, `${keyPrefix}-${n}`);
    return n === 0 ? parts : [<br key={`${keyPrefix}-br${n}`} />, ...parts];
  });
}

/* ------------------------------------------------------------------ */
/*  Lists                                                              */
/* ------------------------------------------------------------------ */

function renderList(items: ListItem[], start: number, key: string, onToggleTask?: ToggleTask): [ReactNode, number] {
  const { indent, ordered } = items[start];
  const entries: { item: ListItem; children: ReactNode[] }[] = [];
  let i = start;
  while (i < items.length && items[i].indent >= indent) {
    if (items[i].indent > indent && entries.length) {
      const [sub, next] = renderList(items, i, `${key}-${i}`, onToggleTask);
      entries[entries.length - 1].children.push(sub);
      i = next;
      continue;
    }
    if (items[i].ordered !== ordered && entries.length) break; // a different kind of list starts here
    entries.push({ item: items[i], children: [] });
    i += 1;
  }

  const hasTasks = entries.some((e) => e.item.task !== null);
  const lis = entries.map(({ item, children }, n) => {
    const k = `${key}-li${n}`;
    const body = renderLines(item.text.split('\n'), k);
    if (item.task === null) {
      return (
        <li key={k}>
          {body}
          {children}
        </li>
      );
    }
    return (
      <li key={k} className={`pb-md-task${item.task ? ' is-done' : ''}`}>
        <button
          type="button"
          role="checkbox"
          aria-checked={item.task}
          className="pb-md-check"
          disabled={!onToggleTask}
          onPointerDown={stop}
          onDoubleClick={stop}
          onClick={(e) => {
            e.stopPropagation();
            onToggleTask?.(item.no);
          }}
        />
        <span className="pb-md-task__text">{body}</span>
        {children}
      </li>
    );
  });

  const className = hasTasks ? 'pb-md-tasks' : undefined;
  const list = ordered ? (
    <ol key={key} start={items[start].start !== 1 ? items[start].start : undefined} className={className}>
      {lis}
    </ol>
  ) : (
    <ul key={key} className={className}>
      {lis}
    </ul>
  );
  return [list, i];
}

/* ------------------------------------------------------------------ */
/*  Blocks                                                             */
/* ------------------------------------------------------------------ */

function renderBlocks(lines: Line[], keyPrefix: string, onToggleTask?: ToggleTask): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  const key = () => `${keyPrefix}-${out.length}`;

  while (i < lines.length) {
    const { text } = lines[i];
    let m: RegExpMatchArray | null;

    if (!text.trim()) {
      i += 1;
      continue;
    }

    // ``` fenced code ```
    if ((m = text.match(FENCE))) {
      const fence = m[1];
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].text.trimStart().startsWith(fence)) code.push(lines[i++].text);
      i += 1; // closing fence (or end of text)
      out.push(
        <pre key={key()}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    if ((m = text.match(HEADING))) {
      const Tag = `h${m[1].length}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      out.push(<Tag key={key()}>{renderInline(m[2], key())}</Tag>);
      i += 1;
      continue;
    }

    if (HR.test(text)) {
      out.push(<hr key={key()} />);
      i += 1;
      continue;
    }

    // > quote (may contain any other blocks)
    if (QUOTE.test(text)) {
      const inner: Line[] = [];
      while (i < lines.length && QUOTE.test(lines[i].text)) {
        inner.push({ text: lines[i].text.replace(QUOTE, ''), no: lines[i].no });
        i += 1;
      }
      out.push(<blockquote key={key()}>{renderBlocks(inner, key(), onToggleTask)}</blockquote>);
      continue;
    }

    // lists: consecutive items, plus indented continuation lines
    if (LIST_ITEM.test(text)) {
      const items: ListItem[] = [];
      while (i < lines.length) {
        const l = lines[i];
        const item = l.text.match(LIST_ITEM);
        if (item) {
          const task = item[4].match(TASK);
          items.push({
            indent: item[1].replace(/\t/g, '    ').length,
            ordered: item[3] !== undefined,
            start: item[3] !== undefined ? Number(item[3]) : 1,
            text: task ? task[2] : item[4],
            task: task ? task[1] !== ' ' : null,
            no: l.no,
          });
        } else if (l.text.trim() && /^\s+/.test(l.text) && !startsBlock(l.text)) {
          items[items.length - 1].text += '\n' + l.text.trim();
        } else break;
        i += 1;
      }
      let at = 0;
      while (at < items.length) {
        const [list, next] = renderList(items, at, key(), onToggleTask);
        out.push(list);
        at = next;
      }
      continue;
    }

    // paragraph: runs until a blank line or another block
    const para: string[] = [];
    while (i < lines.length && lines[i].text.trim() && (para.length === 0 || !startsBlock(lines[i].text))) {
      para.push(lines[i].text);
      i += 1;
    }
    out.push(<p key={key()}>{renderLines(para, key())}</p>);
  }
  return out;
}

/** Flips "- [ ]" <-> "- [x]" on one line of the source text. */
export function toggleTaskLine(source: string, lineNo: number): string {
  const lines = source.split('\n');
  const line = lines[lineNo];
  if (line === undefined) return source;
  lines[lineNo] = line.replace(
    /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\]/,
    (_all, lead: string, mark: string) => `${lead}[${mark === ' ' ? 'x' : ' '}]`,
  );
  return lines.join('\n');
}

export default function Markdown({ source, onToggleTask }: { source: string; onToggleTask?: ToggleTask }) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n').map((text, no) => ({ text, no }));
  return <div className="pb-md">{renderBlocks(lines, 'md', onToggleTask)}</div>;
}
