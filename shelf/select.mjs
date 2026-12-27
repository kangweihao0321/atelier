import { emitKeypressEvents } from 'node:readline';
import { check } from './common.mjs';
import { details } from './catalog.mjs';

export function matches(item, query) {
  return (item.id + ' ' + item.description).toLowerCase().includes(query.toLowerCase());
}

export function select(catalog, previous) {
  const { stdin, stdout } = process;
  check(stdin.isTTY && stdout.isTTY, '选择器需要终端。也可以编辑 shelf.yaml 后执行 sync。');
  const selected = new Set(previous);
  const entries = [...catalog.values()];
  let query = '';
  let searching = false;
  let cursor = 0;
  let showDetails = false;
  let visible = entries;
  const paint = () => {
    visible = entries.filter(entry => matches(entry, query));
    cursor = Math.max(0, Math.min(cursor, visible.length - 1));
    const rows = Math.max(3, (stdout.rows ?? 24) - 9);
    const start = Math.max(0, cursor - Math.floor(rows / 2));
    const lines = [
      `Skill Shelf    已选 ${selected.size}    匹配 ${visible.length}/${entries.length}`,
      `搜索  ${query}${searching ? '▏' : ''}`,
      searching ? '输入关键词  回车保留筛选  Esc 清除' :
        '↑↓ 移动  空格 选择  / 搜索  i 详情  回车预览  q 取消'
    ];
    let group;
    for (const [offset, item] of visible.slice(start, start + rows).entries()) {
      if (group !== item.source) {
        group = item.source;
        lines.push('── ' + group);
      }
      const missing = item.missingUpstream ? ' ⚠ 上游缺失' : '';
      const flagged = item.scripts.length ? ' ⚠ 脚本' : item.unsupported ? ' ⚠ 专用' : '';
      const marker = selected.has(item.id) ? '[x]' : '[ ]';
      const text = `${marker} ${item.name}${missing}${flagged}  ${item.description}`;
      lines.push((start + offset === cursor ? '› ' : '  ') + text.slice(0, Math.max(20, stdout.columns - 10)));
    }
    if (showDetails && visible[cursor]) lines.push(details(visible[cursor]), '按 i 返回');
    stdout.write('\x1b[2J\x1b[H' + lines.join('\n') + '\n');
  };
  emitKeypressEvents(stdin);
  return new Promise(resolve => {
    function finish(result) {
      stdin.off('keypress', onKey);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\x1b[?25h\x1b[?1049l');
      resolve(result);
    }
    function onKey(text, key = {}) {
      if (key.ctrl && key.name === 'c') return finish(null);
      if (searching) {
        if (key.name === 'escape') { query = ''; searching = false; }
        else if (key.name === 'return') searching = false;
        else if (key.name === 'backspace') query = query.slice(0, -1);
        else if (text && !key.ctrl && !key.meta) query += text;
        cursor = 0;
      } else if (key.name === 'escape' || text === 'q') return finish(null);
      else if (key.name === 'return') return finish(selected);
      else if (key.name === 'up') cursor--;
      else if (key.name === 'down') cursor++;
      else if (text === '/') { query = ''; searching = true; showDetails = false; }
      else if (text === 'i') showDetails = !showDetails;
      else if (key.name === 'space' && visible[cursor]) {
        const id = visible[cursor].id;
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
      }
      paint();
    }
    stdin.setRawMode(true);
    stdin.on('keypress', onKey);
    stdin.resume();
    stdout.write('\x1b[?1049h\x1b[?25l');
    paint();
  });
}
