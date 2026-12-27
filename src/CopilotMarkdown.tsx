import type { ReactNode } from 'react';

/** 渲染行内 Markdown：粗体 **...**、行内代码 `...`、斜体 *...*（纯 React 节点，零 XSS 风险）。 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={`${keyPrefix}_c_${idx}`} className="copilot-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={`${keyPrefix}_b_${idx}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={`${keyPrefix}_i_${idx}`}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
    idx += 1;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/** 轻量安全 Markdown 富文本渲染器：支持 GFM 表格、标题、有序/无序列表、代码块、引用与粗体。 */
export function CopilotMarkdown({ content }: { content: string }) {
  const lines = String(content || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1) Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={`b_${key++}`} className="copilot-code-block">
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // 2) GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(lines[i]);
      i += 2;
      const bodyRows: string[][] = [];
      while (
        i < lines.length &&
        lines[i].trim().includes('|') &&
        !lines[i].trim().startsWith('```')
      ) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={`b_${key++}`} className="copilot-table-wrap">
          <table className="copilot-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={`th_${hi}`}>{renderInline(h, `th_${key}_${hi}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={`tr_${ri}`}>
                  {headers.map((_, ci) => (
                    <td key={`td_${ri}_${ci}`}>
                      {renderInline(row[ci] ?? '', `td_${key}_${ri}_${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 3) Heading
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls = `copilot-h copilot-h${level}`;
      blocks.push(
        <div key={`b_${key++}`} className={cls}>
          {renderInline(text, `h_${key}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    // 4) Horizontal rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push(<hr key={`b_${key++}`} className="copilot-hr" />);
      i += 1;
      continue;
    }

    // 5) Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote key={`b_${key++}`} className="copilot-quote">
          {renderInline(quoteLines.join(' '), `q_${key}`)}
        </blockquote>,
      );
      continue;
    }

    // 6) Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`b_${key++}`} className="copilot-list">
          {items.map((item, li) => (
            <li key={`li_${li}`}>{renderInline(item, `ul_${key}_${li}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // 7) Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`b_${key++}`} className="copilot-list ordered">
          {items.map((item, li) => (
            <li key={`ol_${li}`}>{renderInline(item, `ol_${key}_${li}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // 8) Paragraph (merge consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !(lines[i].trim().includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`b_${key++}`} className="copilot-p">
        {renderInline(paraLines.join('\n'), `p_${key}`)}
      </p>,
    );
  }

  return <div className="copilot-md">{blocks}</div>;
}
