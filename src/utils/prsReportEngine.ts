import {
  queryScadaHistorySample,
  ScadaHistorySamplePoint,
  ScadaSampleMode
} from './scadaClient';
import type { ScadaFacilityNode } from '../types';

// ============================================================================
// 1. 报表文档模型定义 (深瑞 PRS-7000 自由单元格组态规约)
// ============================================================================
export type HorizontalAlign = 'left' | 'center' | 'right';
export type VerticalAlign = 'top' | 'middle' | 'bottom';

export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  fontSize?: number;
  align?: HorizontalAlign;
  vAlign?: VerticalAlign;
  color?: string;
  bgColor?: string;
  border?: boolean;
  decimals?: number | 'auto';
}

export interface CellData {
  raw: string; // 原始输入文本或公式 (以 '=' 开头为公式/取数函数)
  style?: CellStyle;
}

export interface MergeRange {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export interface ReportTemplateDoc {
  id: string;
  name: string;
  rowCount: number;
  colCount: number;
  colWidths: number[];
  rowHeights: number[];
  cells: Record<string, CellData>; // key: "r,c" (0-indexed)
  merges: MergeRange[];
  defaultTimePace: number; // 默认 curve 取数步长 (秒): 300 / 900 / 3600
  defaultPeriodMode?: 'daily' | 'monthly'; // 建议统计周期模式
}

export interface EvaluatedCell {
  raw: string;
  value: number | string | boolean | null;
  displayText: string;
  error?: string;
  isFormula: boolean;
  style: CellStyle;
}

export interface ReportEvalContext {
  startStr: string;
  endStr: string;
  baseDate: string; // YYYY-MM-DD
  periodLabel: string;
  timePace?: number;
}

export interface ReportEvalResult {
  cells: Record<string, EvaluatedCell>;
  diagnostics: Array<{ pointId: number; message: string }>;
  totalRequests: number;
  totalPointsQueried: number;
  costMs: number;
}

// ============================================================================
// 2. 坐标转换与引用偏移工具 (A1 <-> (r, c))
// ============================================================================
export function colIndexToLetter(col: number): string {
  let s = '';
  let n = col + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function letterToColIndex(letters: string): number {
  const upper = letters.toUpperCase();
  let col = 0;
  for (let i = 0; i < upper.length; i++) {
    col = col * 26 + (upper.charCodeAt(i) - 64);
  }
  return col - 1;
}

export function cellCoordToLabel(r: number, c: number): string {
  return `${colIndexToLetter(c)}${r + 1}`;
}

export function parseCellRef(refStr: string): { row: number; col: number; absRow: boolean; absCol: boolean } | null {
  const m = refStr.trim().match(/^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,4})$/);
  if (!m) return null;
  const col = letterToColIndex(m[2]);
  const row = Number(m[4]) - 1;
  if (col < 0 || row < 0) return null;
  return {
    row,
    col,
    absCol: m[1] === '$',
    absRow: m[3] === '$'
  };
}

export function cellKey(r: number, c: number): string {
  return `${r},${c}`;
}

/**
 * 复制或向下/向右自动填充时偏移公式中的相对单元格引用 (尊重 $ 绝对引用)
 */
export function shiftFormulaReferences(raw: string, dRow: number, dCol: number): string {
  if (!raw || !raw.startsWith('=')) {
    const trimmed = raw.trim();
    // 若非公式但形如 HH:MM 整点时间，支持向下填充自动递增 1 小时
    const tm = trimmed.match(/^(\d{2}):(\d{2})$/);
    if (tm && dRow !== 0 && dCol === 0) {
      const hh = (Number(tm[1]) + dRow + 2400) % 24;
      const pad = (n: number) => (n < 10 ? '0' + n : String(n));
      return `${pad(hh)}:${tm[2]}`;
    }
    // 若非公式但形如 01日 / 1日 / 1号，支持向下填充自动递增日号 (1~31)
    const dayMatch = trimmed.match(/^(\d{1,2})([日号])$/);
    if (dayMatch && dRow !== 0 && dCol === 0) {
      const nextDay = Number(dayMatch[1]) + dRow;
      if (nextDay >= 1 && nextDay <= 31) {
        const numStr = dayMatch[1].length >= 2 && nextDay < 10 ? '0' + nextDay : String(nextDay);
        return `${numStr}${dayMatch[2]}`;
      }
    }
    return raw;
  }

  // 保护字符串字面量不被误替换
  const literals: string[] = [];
  const masked = raw.replace(/(["'])(?:\\.|(?!\1).)*\1/g, (m) => {
    literals.push(m);
    return `__STR_${literals.length - 1}__`;
  });

  const shifted = masked.replace(/(\$?)([A-Za-z]{1,3})(\$?)(\d{1,4})\b/g, (full, absC, colLetters, absR, rowNumStr, offset) => {
    // 排除紧跟 '(' 的函数名或类似字母数字后缀
    const nextChar = masked[offset + full.length];
    const prevChar = offset > 0 ? masked[offset - 1] : '';
    if (nextChar === '(' || /[A-Za-z0-9_]/.test(prevChar)) return full;

    const parsed = parseCellRef(full);
    if (!parsed) return full;

    const newCol = parsed.absCol ? parsed.col : Math.max(0, parsed.col + dCol);
    const newRow = parsed.absRow ? parsed.row : Math.max(0, parsed.row + dRow);
    return `${absC}${colIndexToLetter(newCol)}${absR}${newRow + 1}`;
  });

  return shifted.replace(/__STR_(\d+)__/g, (_, idx) => literals[Number(idx)] ?? '');
}

// ============================================================================
// 3. 递归下降公式词法/语法解析器 (无 eval，安全高效)
// ============================================================================
type TokenType = 'NUMBER' | 'STRING' | 'IDENT' | 'CELL' | 'OP' | 'LPAREN' | 'RPAREN' | 'COMMA' | 'COLON' | 'EOF';

interface Token {
  type: TokenType;
  value: string;
}

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = expr.length;

  while (i < len) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let str = '';
      while (i < len && expr[i] !== quote) {
        if (expr[i] === '\\' && i + 1 < len) {
          i++;
        }
        str += expr[i++];
      }
      if (i < len && expr[i] === quote) i++;
      tokens.push({ type: 'STRING', value: str });
      continue;
    }

    if (/\d/.test(ch) || (ch === '.' && i + 1 < len && /\d/.test(expr[i + 1]))) {
      let numStr = '';
      while (i < len && /[\d.]/.test(expr[i])) {
        numStr += expr[i++];
      }
      tokens.push({ type: 'NUMBER', value: numStr });
      continue;
    }

    // 匹配单元格引用 ($A$1 / B12) 或标识符 (SUM / YC / TRUE)
    if (/[A-Za-z_$]/.test(ch)) {
      let word = '';
      while (i < len && /[A-Za-z0-9_$]/.test(expr[i])) {
        word += expr[i++];
      }
      if (i < len && expr[i] === '(') {
        tokens.push({ type: 'IDENT', value: word.toUpperCase() });
      } else if (/^\$?[A-Za-z]{1,3}\$?\d{1,4}$/.test(word)) {
        tokens.push({ type: 'CELL', value: word });
      } else {
        tokens.push({ type: 'IDENT', value: word.toUpperCase() });
      }
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',' });
      i++;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'COLON', value: ':' });
      i++;
      continue;
    }

    // 多字符比较运算符
    const two = expr.slice(i, i + 2);
    if (two === '>=' || two === '<=' || two === '<>' || two === '!=' || two === '==') {
      tokens.push({ type: 'OP', value: two });
      i += 2;
      continue;
    }

    if ('+-*/^&><='.includes(ch)) {
      tokens.push({ type: 'OP', value: ch });
      i++;
      continue;
    }

    throw new Error(`无法识别的符号: ${ch}`);
  }

  tokens.push({ type: 'EOF', value: '' });
  return tokens;
}

type AstNode =
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'cell'; ref: string }
  | { kind: 'range'; start: string; end: string }
  | { kind: 'unary'; op: string; arg: AstNode }
  | { kind: 'binary'; op: string; left: AstNode; right: AstNode }
  | { kind: 'call'; name: string; args: AstNode[] };

function parseExpression(expr: string): AstNode {
  const tokens = tokenize(expr);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const parseOrComparison = (): AstNode => {
    let left = parseConcat();
    while (peek().type === 'OP' && ['=', '==', '!=', '<>', '>', '<', '>=', '<='].includes(peek().value)) {
      const op = next().value;
      const right = parseConcat();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseConcat = (): AstNode => {
    let left = parseAddSub();
    while (peek().type === 'OP' && peek().value === '&') {
      const op = next().value;
      const right = parseAddSub();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseAddSub = (): AstNode => {
    let left = parseMulDiv();
    while (peek().type === 'OP' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      const right = parseMulDiv();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseMulDiv = (): AstNode => {
    let left = parsePower();
    while (peek().type === 'OP' && (peek().value === '*' || peek().value === '/')) {
      const op = next().value;
      const right = parsePower();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parsePower = (): AstNode => {
    let left = parseUnary();
    while (peek().type === 'OP' && peek().value === '^') {
      const op = next().value;
      const right = parseUnary();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseUnary = (): AstNode => {
    if (peek().type === 'OP' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      return { kind: 'unary', op, arg: parseUnary() };
    }
    return parsePrimary();
  };

  const parsePrimary = (): AstNode => {
    const tk = peek();
    if (tk.type === 'NUMBER') {
      next();
      return { kind: 'number', value: Number(tk.value) };
    }
    if (tk.type === 'STRING') {
      next();
      return { kind: 'string', value: tk.value };
    }
    if (tk.type === 'LPAREN') {
      next();
      const inner = parseOrComparison();
      if (peek().type !== 'RPAREN') throw new Error('缺少右括号 )');
      next();
      return inner;
    }
    if (tk.type === 'CELL') {
      next();
      if (peek().type === 'COLON') {
        next();
        const endTk = next();
        if (endTk.type !== 'CELL') throw new Error('区域引用冒号后必须为单元格坐标');
        return { kind: 'range', start: tk.value, end: endTk.value };
      }
      return { kind: 'cell', ref: tk.value };
    }
    if (tk.type === 'IDENT') {
      next();
      if (peek().type === 'LPAREN') {
        next();
        const args: AstNode[] = [];
        if (peek().type !== 'RPAREN') {
          args.push(parseOrComparison());
          while (peek().type === 'COMMA') {
            next();
            args.push(parseOrComparison());
          }
        }
        if (peek().type !== 'RPAREN') throw new Error(`函数 ${tk.value} 缺少右括号 )`);
        next();
        return { kind: 'call', name: tk.value, args };
      }
      if (tk.value === 'TRUE') return { kind: 'bool', value: true };
      if (tk.value === 'FALSE') return { kind: 'bool', value: false };
      throw new Error(`未知标识符: ${tk.value}`);
    }
    throw new Error(`语法错误: ${tk.value || '意外结束'}`);
  };

  const ast = parseOrComparison();
  if (peek().type !== 'EOF') {
    throw new Error(`多余字符: ${peek().value}`);
  }
  return ast;
}

// ============================================================================
// 4. SCADA 取数函数识别、时间解析与批量高效查询调度
// ============================================================================
const SCADA_FUNC_NAMES = new Set([
  'YC',
  'HIST',
  'DD',
  'DD_INC',
  'MAX_PT',
  'MAX_TIME',
  'MIN_PT',
  'MIN_TIME',
  'AVG_PT',
  'COUNT_PT',
  'PASS_RATE',
  'LOAD_RATE',
  'PEAK_VALLEY_DIFF',
  'OVER_LIMIT_CNT'
]);

interface ScadaCallDescriptor {
  funcName: string;
  pointId: number;
  startStr: string;
  endStr: string;
  targetTimestampStr?: string; // 精确时刻点（YC/HIST/DD）
  mode: ScadaSampleMode;
  timePace: number;
  lowerLimit?: number;
  upperLimit?: number;
  ratedCapacity?: number;
  invalidDay?: boolean; // 例如小月 31 日或平年 2 月 29/30/31 日，直接返回 null 不发查询
}

const pad2 = (n: number) => (n < 10 ? '0' + n : String(n));

const formatDateTimeStr = (d: Date): string =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

const parseLocalMs = (s: string): number => {
  if (!s) return 0;
  const ms = new Date(s.trim().replace(' ', 'T')).getTime();
  return isNaN(ms) ? 0 : ms;
};

const daysInYearMonth = (year: number, month1Based: number): number => {
  if (!year || !month1Based || month1Based < 1 || month1Based > 12) return 31;
  return new Date(year, month1Based, 0).getDate();
};

const isRecognizedRowToken = (text: string, allowPlainDayNum: boolean): boolean => {
  if (/^\d{4}-\d{2}-\d{2}(\s+\d{2}:\d{2}(:\d{2})?)?$/.test(text)) return true;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(text)) return true;
  if (/^\d{1,2}[日号](\s+\d{1,2}:\d{2}(:\d{2})?)?$/.test(text)) return true;
  if (/^\d{1,2}月\d{1,2}[日号]?(\s+\d{1,2}:\d{2}(:\d{2})?)?$/.test(text)) return true;
  if (/^\d{1,2}[-/]\d{1,2}(\s+\d{1,2}:\d{2}(:\d{2})?)?$/.test(text)) return true;
  if (allowPlainDayNum && /^\d{1,2}$/.test(text)) {
    const n = Number(text);
    return n >= 1 && n <= 31;
  }
  return false;
};

/**
 * 若参数包含 "@ROW"，则从当前行左侧查找最近的时间或日期标签（支持 00:00、01日~31日、11-05、YYYY-MM-DD 等）
 */
function resolveRowTimeToken(row: number, col: number, cells: Record<string, CellData>, ctx: ReportEvalContext): string {
  const spanDays = (parseLocalMs(ctx.endStr) - parseLocalMs(ctx.startStr)) / 86400000;
  const isMultiDayCtx = spanDays > 1.5;

  // 第一轮：优先识别明确带日期/时刻分隔符的标签（避免被纯数字序号干扰）
  for (let c = col - 1; c >= 0; c--) {
    const text = (cells[cellKey(row, c)]?.raw || '').trim();
    if (text && isRecognizedRowToken(text, false)) return text;
  }
  for (let c = 0; c < 4; c++) {
    const text = (cells[cellKey(row, c)]?.raw || '').trim();
    if (text && isRecognizedRowToken(text, false)) return text;
  }

  // 第二轮：在多日/月报上下文下，若左侧首列为 1~31 纯数字日号，也允许识别为当月第 N 日
  if (isMultiDayCtx) {
    for (let c = 0; c < Math.min(col, 2); c++) {
      const text = (cells[cellKey(row, c)]?.raw || '').trim();
      if (text && isRecognizedRowToken(text, true)) return text;
    }
  }
  return '';
}

function resolveTimeArgToWindow(
  argStr: string,
  row: number,
  col: number,
  cells: Record<string, CellData>,
  ctx: ReportEvalContext
): { startStr: string; endStr: string; targetTimeStr?: string; isDayOnly?: boolean; invalidDay?: boolean } {
  let token = (argStr || '').trim();
  if (token.toUpperCase() === '@ROW') {
    token = resolveRowTimeToken(row, col, cells, ctx);
  }

  if (!token) {
    return { startStr: ctx.startStr, endStr: ctx.endStr };
  }

  const upperToken = token.toUpperCase();
  const [baseYStr, baseMStr] = (ctx.baseDate || '').split('-');
  const baseY = Number(baseYStr) || new Date().getFullYear();
  const baseM = Number(baseMStr) || new Date().getMonth() + 1;

  if (upperToken === 'MONTH_START' || token === '月初') {
    const dayStr = `${baseY}-${pad2(baseM)}-01`;
    return {
      startStr: `${dayStr} 00:00:00`,
      endStr: `${dayStr} 23:59:59`,
      targetTimeStr: `${dayStr} 00:00:00`,
      isDayOnly: true
    };
  }
  if (upperToken === 'MONTH_END' || token === '月末') {
    const last = daysInYearMonth(baseY, baseM);
    const dayStr = `${baseY}-${pad2(baseM)}-${pad2(last)}`;
    return {
      startStr: `${dayStr} 00:00:00`,
      endStr: `${dayStr} 23:59:59`,
      targetTimeStr: `${dayStr} 23:59:59`,
      isDayOnly: true
    };
  }

  // 相对偏移 "-1h", "-30m", "-1d"
  const relMatch = token.match(/^([+-]?\d+)\s*([hmdHMD])$/);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const baseMs = parseLocalMs(ctx.endStr) || Date.now();
    const mult = unit === 'h' ? 3600000 : unit === 'm' ? 60000 : 86400000;
    const tDate = new Date(baseMs + amount * mult);
    const tStr = formatDateTimeStr(tDate);
    return { startStr: ctx.startStr, endStr: ctx.endStr, targetTimeStr: tStr };
  }

  // 月内日号："01日"、"1日"、"15号" 或纯数字 "1"~"31" (可附带 " HH:MM")
  const domMatch = token.match(/^(\d{1,2})(?:[日号])?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (domMatch && !token.includes(':') || (domMatch && /[日号]/.test(token))) {
    const dayNum = Number(domMatch[1]);
    const maxDay = daysInYearMonth(baseY, baseM);
    if (dayNum < 1 || dayNum > maxDay) {
      return { startStr: ctx.startStr, endStr: ctx.endStr, isDayOnly: true, invalidDay: true };
    }
    const dayStr = `${baseY}-${pad2(baseM)}-${pad2(dayNum)}`;
    if (domMatch[2] !== undefined) {
      const hh = Number(domMatch[2]);
      const mm = Number(domMatch[3]);
      const ss = Number(domMatch[4] || 0);
      const tStr = hh === 24 && mm === 0
        ? `${dayStr} 23:59:59`
        : `${dayStr} ${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
      return {
        startStr: `${dayStr} 00:00:00`,
        endStr: `${dayStr} 23:59:59`,
        targetTimeStr: tStr
      };
    }
    return {
      startStr: `${dayStr} 00:00:00`,
      endStr: `${dayStr} 23:59:59`,
      isDayOnly: true
    };
  }

  // 月-日："11-05"、"11/5"、"11月5日" (可附带 " HH:MM")
  const mdMatch = token.match(/^(\d{1,2})(?:月|[-/])(\d{1,2})[日号]?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (mdMatch) {
    const mmNum = Number(mdMatch[1]);
    const ddNum = Number(mdMatch[2]);
    const maxDay = daysInYearMonth(baseY, mmNum);
    if (mmNum < 1 || mmNum > 12 || ddNum < 1 || ddNum > maxDay) {
      return { startStr: ctx.startStr, endStr: ctx.endStr, isDayOnly: true, invalidDay: true };
    }
    const dayStr = `${baseY}-${pad2(mmNum)}-${pad2(ddNum)}`;
    if (mdMatch[3] !== undefined) {
      const hh = Number(mdMatch[3]);
      const mi = Number(mdMatch[4]);
      const ss = Number(mdMatch[5] || 0);
      const tStr = hh === 24 && mi === 0
        ? `${dayStr} 23:59:59`
        : `${dayStr} ${pad2(hh)}:${pad2(mi)}:${pad2(ss)}`;
      return {
        startStr: `${dayStr} 00:00:00`,
        endStr: `${dayStr} 23:59:59`,
        targetTimeStr: tStr
      };
    }
    return {
      startStr: `${dayStr} 00:00:00`,
      endStr: `${dayStr} 23:59:59`,
      isDayOnly: true
    };
  }

  // 仅 HH:MM 或 HH:MM:SS -> 拼接到基准日
  const hmMatch = token.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (hmMatch) {
    const hh = Number(hmMatch[1]);
    const mm = Number(hmMatch[2]);
    const ss = Number(hmMatch[3] || 0);
    if (hh === 24 && mm === 0) {
      return {
        startStr: `${ctx.baseDate} 00:00:00`,
        endStr: `${ctx.baseDate} 23:59:59`,
        targetTimeStr: `${ctx.baseDate} 23:59:59`
      };
    }
    const target = `${ctx.baseDate} ${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
    return {
      startStr: `${ctx.baseDate} 00:00:00`,
      endStr: `${ctx.baseDate} 23:59:59`,
      targetTimeStr: target
    };
  }

  // 仅日期 YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(token)) {
    return {
      startStr: `${token} 00:00:00`,
      endStr: `${token} 23:59:59`,
      isDayOnly: true
    };
  }

  // 完整日期时间 YYYY-MM-DD HH:MM(:SS)
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2})?$/.test(token)) {
    const full = token.length === 16 ? `${token}:00` : token;
    const day = full.slice(0, 10);
    return {
      startStr: `${day} 00:00:00`,
      endStr: `${day} 23:59:59`,
      targetTimeStr: full
    };
  }

  return { startStr: ctx.startStr, endStr: ctx.endStr };
}

function literalNodeToStringOrNumber(node: AstNode): string | number | null {
  if (node.kind === 'number') return node.value;
  if (node.kind === 'string') return node.value;
  if (node.kind === 'unary' && node.op === '-' && node.arg.kind === 'number') return -node.arg.value;
  return null;
}

function buildScadaDescriptor(
  funcName: string,
  args: AstNode[],
  row: number,
  col: number,
  cells: Record<string, CellData>,
  ctx: ReportEvalContext
): ScadaCallDescriptor | null {
  if (args.length < 1) return null;
  const rawId = literalNodeToStringOrNumber(args[0]);
  const pointId = Number(rawId);
  if (!pointId || isNaN(pointId)) return null;

  const arg1 = args[1] ? literalNodeToStringOrNumber(args[1]) : null;
  const arg2 = args[2] ? literalNodeToStringOrNumber(args[2]) : null;
  const arg3 = args[3] ? literalNodeToStringOrNumber(args[3]) : null;
  const arg4 = args[4] ? literalNodeToStringOrNumber(args[4]) : null;
  const arg1Str = arg1 !== null ? String(arg1) : '';
  const arg2Str = arg2 !== null ? String(arg2) : '';
  const arg3Str = arg3 !== null ? String(arg3) : '';
  const arg4Str = arg4 !== null ? String(arg4) : '';

  if (funcName === 'YC' || funcName === 'HIST' || funcName === 'DD') {
    const upperArg1 = arg1Str.trim().toUpperCase();
    const resolved = resolveTimeArgToWindow(arg1Str, row, col, cells, ctx);
    let mode: ScadaSampleMode = 'curve';
    if (funcName === 'HIST' && arg2Str.toLowerCase() === 'common') {
      mode = 'common';
    }

    let targetTimestampStr: string | undefined =
      upperArg1 === 'START' || upperArg1 === 'MONTH_START' || arg1Str.trim() === '月初'
        ? 'START'
        : upperArg1 === 'END' || upperArg1 === 'MONTH_END' || arg1Str.trim() === '月末'
        ? 'END'
        : resolved.targetTimeStr || (resolved.isDayOnly ? 'END' : undefined);

    // YC / DD 支持第 3 参数 [atTime]: "START" / "END" / "HH:MM"，便于月报取每日起码(00:00)与止码(24:00)
    if ((funcName === 'YC' || funcName === 'DD') && arg2Str.trim()) {
      const upperArg2 = arg2Str.trim().toUpperCase();
      if (upperArg2 === 'START' || upperArg2 === 'END') {
        targetTimestampStr = upperArg2;
      } else {
        const hm = arg2Str.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        if (hm) {
          const dayPrefix = resolved.startStr.slice(0, 10);
          const hh = Number(hm[1]);
          const mm = Number(hm[2]);
          const ss = Number(hm[3] || 0);
          targetTimestampStr =
            hh === 24 && mm === 0
              ? `${dayPrefix} 23:59:59`
              : `${dayPrefix} ${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
        }
      }
    }

    return {
      funcName,
      pointId,
      startStr: resolved.startStr,
      endStr: resolved.endStr,
      targetTimestampStr,
      mode,
      timePace: ctx.timePace ?? 3600,
      invalidDay: Boolean(resolved.invalidDay)
    };
  }

  if (
    funcName === 'DD_INC' ||
    funcName === 'MAX_PT' ||
    funcName === 'MAX_TIME' ||
    funcName === 'MIN_PT' ||
    funcName === 'MIN_TIME' ||
    funcName === 'AVG_PT' ||
    funcName === 'COUNT_PT' ||
    funcName === 'PEAK_VALLEY_DIFF'
  ) {
    let startStr = ctx.startStr;
    let endStr = ctx.endStr;
    let invalidDay = false;

    if (arg1Str && arg2Str) {
      const r1 = resolveTimeArgToWindow(arg1Str, row, col, cells, ctx);
      const r2 = resolveTimeArgToWindow(arg2Str, row, col, cells, ctx);
      startStr = r1.targetTimeStr || r1.startStr;
      endStr = r2.targetTimeStr || r2.endStr;
      invalidDay = Boolean(r1.invalidDay || r2.invalidDay);
    } else if (arg1Str) {
      const r1 = resolveTimeArgToWindow(arg1Str, row, col, cells, ctx);
      startStr = r1.startStr;
      endStr = r1.endStr;
      invalidDay = Boolean(r1.invalidDay);
    }

    const mode: ScadaSampleMode =
      funcName === 'MAX_PT' || funcName === 'MAX_TIME'
        ? 'max'
        : funcName === 'MIN_PT' || funcName === 'MIN_TIME'
        ? 'min'
        : funcName === 'PEAK_VALLEY_DIFF'
        ? 'max_min'
        : 'curve';

    return {
      funcName,
      pointId,
      startStr,
      endStr,
      mode,
      timePace: ctx.timePace ?? 3600,
      invalidDay
    };
  }

  if (funcName === 'LOAD_RATE') {
    const cap = args[1] ? Number(literalNodeToStringOrNumber(args[1])) : undefined;
    let startStr = ctx.startStr;
    let endStr = ctx.endStr;
    let invalidDay = false;

    if (arg2Str && arg3Str) {
      const r1 = resolveTimeArgToWindow(arg2Str, row, col, cells, ctx);
      const r2 = resolveTimeArgToWindow(arg3Str, row, col, cells, ctx);
      startStr = r1.targetTimeStr || r1.startStr;
      endStr = r2.targetTimeStr || r2.endStr;
      invalidDay = Boolean(r1.invalidDay || r2.invalidDay);
    } else if (arg2Str) {
      const r1 = resolveTimeArgToWindow(arg2Str, row, col, cells, ctx);
      startStr = r1.startStr;
      endStr = r1.endStr;
      invalidDay = Boolean(r1.invalidDay);
    }

    return {
      funcName,
      pointId,
      startStr,
      endStr,
      mode: 'curve',
      timePace: ctx.timePace ?? 900,
      ratedCapacity: cap !== undefined && !isNaN(cap) ? cap : undefined,
      invalidDay
    };
  }

  if (funcName === 'PASS_RATE' || funcName === 'OVER_LIMIT_CNT') {
    const low = args[1] ? Number(literalNodeToStringOrNumber(args[1])) : undefined;
    const high = args[2] ? Number(literalNodeToStringOrNumber(args[2])) : undefined;
    let startStr = ctx.startStr;
    let endStr = ctx.endStr;
    let invalidDay = false;

    if (arg3Str && arg4Str) {
      const r1 = resolveTimeArgToWindow(arg3Str, row, col, cells, ctx);
      const r2 = resolveTimeArgToWindow(arg4Str, row, col, cells, ctx);
      startStr = r1.targetTimeStr || r1.startStr;
      endStr = r2.targetTimeStr || r2.endStr;
      invalidDay = Boolean(r1.invalidDay || r2.invalidDay);
    } else if (arg3Str) {
      const r1 = resolveTimeArgToWindow(arg3Str, row, col, cells, ctx);
      startStr = r1.startStr;
      endStr = r1.endStr;
      invalidDay = Boolean(r1.invalidDay);
    }

    return {
      funcName,
      pointId,
      startStr,
      endStr,
      mode: 'curve',
      timePace: ctx.timePace ?? 900,
      lowerLimit: low !== undefined && !isNaN(low) ? low : undefined,
      upperLimit: high !== undefined && !isNaN(high) ? high : undefined,
      invalidDay
    };
  }

  return null;
}

/**
 * 根据报表中实际引用到的时刻颗粒度自动推断曲线采样间隔（秒）
 */
function inferCurvePaceFromDescriptors(descriptors: ScadaCallDescriptor[], fallbackPace = 900): number {
  let pace = 3600;
  let hasPointTimeTarget = false;
  let hasStatWithoutTime = false;

  for (const d of descriptors) {
    if (d.mode !== 'curve') continue;
    const t = d.targetTimestampStr;
    if (t && t !== 'START' && t !== 'END') {
      hasPointTimeTarget = true;
      const m = t.match(/\b\d{2}:(\d{2})(?::(\d{2}))?$/);
      if (m) {
        const mm = Number(m[1]);
        const ss = Number(m[2] || 0);
        if (ss !== 0 || mm % 5 !== 0) {
          return 60;
        }
        if (mm % 15 !== 0) {
          pace = Math.min(pace, 300);
        } else if (mm !== 0) {
          pace = Math.min(pace, 900);
        }
      }
    } else if (
      d.funcName === 'AVG_PT' ||
      d.funcName === 'COUNT_PT' ||
      d.funcName === 'PASS_RATE' ||
      d.funcName === 'OVER_LIMIT_CNT' ||
      d.funcName === 'LOAD_RATE' ||
      d.funcName === 'DD_INC' ||
      t === 'START' ||
      t === 'END'
    ) {
      hasStatWithoutTime = true;
    }
  }

  if (!hasPointTimeTarget && hasStatWithoutTime) {
    return fallbackPace;
  }
  return pace;
}

function collectScadaCallsInAst(
  node: AstNode,
  row: number,
  col: number,
  cells: Record<string, CellData>,
  ctx: ReportEvalContext,
  out: ScadaCallDescriptor[]
) {
  if (node.kind === 'call') {
    if (SCADA_FUNC_NAMES.has(node.name)) {
      const desc = buildScadaDescriptor(node.name, node.args, row, col, cells, ctx);
      if (desc && !desc.invalidDay) out.push(desc);
    }
    node.args.forEach(a => collectScadaCallsInAst(a, row, col, cells, ctx, out));
  } else if (node.kind === 'binary') {
    collectScadaCallsInAst(node.left, row, col, cells, ctx, out);
    collectScadaCallsInAst(node.right, row, col, cells, ctx, out);
  } else if (node.kind === 'unary') {
    collectScadaCallsInAst(node.arg, row, col, cells, ctx, out);
  }
}

// ============================================================================
// 5. 报表完整求值引擎 (批处理取数 + 拓扑求值)
// ============================================================================
export async function evaluateReportDocument(
  doc: ReportTemplateDoc,
  ctx: ReportEvalContext,
  signal?: AbortSignal
): Promise<ReportEvalResult> {
  const t0 = performance.now();
  const parsedAstMap = new Map<string, AstNode>();
  const parseErrors = new Map<string, string>();
  const allDescriptors: ScadaCallDescriptor[] = [];

  // 第一步：解析全表公式，收集所有 SCADA 取数需求
  for (const [k, cell] of Object.entries(doc.cells)) {
    const raw = (cell.raw ?? '').trim();
    if (!raw.startsWith('=')) continue;
    const [rStr, cStr] = k.split(',');
    const r = Number(rStr);
    const c = Number(cStr);
    try {
      const ast = parseExpression(raw.slice(1));
      parsedAstMap.set(k, ast);
      collectScadaCallsInAst(ast, r, c, doc.cells, ctx, allDescriptors);
    } catch (err: any) {
      parseErrors.set(k, err?.message || '公式语法错误');
    }
  }

  // 根据左侧时刻粒度自动匹配曲线采样步长，无需人工选择
  if (ctx.timePace === undefined) {
    const inferredPace = inferCurvePaceFromDescriptors(allDescriptors);
    for (const desc of allDescriptors) {
      if (desc.mode === 'curve') {
        desc.timePace = inferredPace;
      }
    }
  }

  // 第二步：智能分组合并请求，保护凝思 MySQL 历史库并极速支持 31 天月报
  // 1) 同窗口下同时有 max 与 min 时自动合并为 max_min；
  // 2) 同步长下存在 >=3 个短周期 curve 窗口（如月报 01日~31日）时自动合并为整月/半月分片 curve 请求后本地切片！
  interface QueryGroup {
    key: string;
    mode: ScadaSampleMode;
    timePace: number;
    startStr: string;
    endStr: string;
    ids: Set<number>;
  }
  const groupsMap = new Map<string, QueryGroup>();

  for (const desc of allDescriptors) {
    if (desc.invalidDay) continue;
    const gKey = `${desc.mode}|${desc.mode === 'curve' ? desc.timePace : 0}|${desc.startStr}|${desc.endStr}`;
    let g = groupsMap.get(gKey);
    if (!g) {
      g = {
        key: gKey,
        mode: desc.mode,
        timePace: desc.timePace,
        startStr: desc.startStr,
        endStr: desc.endStr,
        ids: new Set<number>()
      };
      groupsMap.set(gKey, g);
    }
    g.ids.add(desc.pointId);
  }

  const seriesCache = new Map<string, { ok: boolean; msg: string; points: ScadaHistorySamplePoint[] }>();
  const diagMap = new Map<number, string>();
  let totalRequests = 0;
  const queriedPointIds = new Set<number>();

  const BATCH_LIMIT = 25;
  const groupTasks: Array<{
    group: QueryGroup;
    batchIds: number[];
    targetGroups?: QueryGroup[]; // 若为合并大窗口，完成后向这些子组切片分发缓存
  }> = [];

  // A. 将同窗口重叠的 max + min 合并为 max_min
  const windowGroupsBySpan = new Map<string, { maxG?: QueryGroup; minG?: QueryGroup; maxMinG?: QueryGroup }>();
  const curveGroupsByPace = new Map<number, QueryGroup[]>();
  const commonGroups: QueryGroup[] = [];

  for (const g of groupsMap.values()) {
    if (g.mode === 'max' || g.mode === 'min' || g.mode === 'max_min') {
      const spanKey = `${g.startStr}|${g.endStr}`;
      let entry = windowGroupsBySpan.get(spanKey);
      if (!entry) {
        entry = {};
        windowGroupsBySpan.set(spanKey, entry);
      }
      if (g.mode === 'max') entry.maxG = g;
      else if (g.mode === 'min') entry.minG = g;
      else entry.maxMinG = g;
    } else if (g.mode === 'curve') {
      const list = curveGroupsByPace.get(g.timePace) || [];
      list.push(g);
      curveGroupsByPace.set(g.timePace, list);
    } else {
      commonGroups.push(g);
    }
  }

  for (const [spanKey, entry] of windowGroupsBySpan.entries()) {
    const active = [entry.maxG, entry.minG, entry.maxMinG].filter((x): x is QueryGroup => Boolean(x));
    if (active.length === 1) {
      const g = active[0];
      const idArr = Array.from(g.ids);
      idArr.forEach(id => queriedPointIds.add(id));
      for (let i = 0; i < idArr.length; i += BATCH_LIMIT) {
        groupTasks.push({ group: g, batchIds: idArr.slice(i, i + BATCH_LIMIT) });
      }
    } else if (active.length > 1) {
      const mergedIds = new Set<number>();
      active.forEach(g => g.ids.forEach(id => mergedIds.add(id)));
      const [sStr, eStr] = spanKey.split('|');
      const mergedGroup: QueryGroup = {
        key: `max_min|0|${sStr}|${eStr}`,
        mode: 'max_min',
        timePace: 0,
        startStr: sStr,
        endStr: eStr,
        ids: mergedIds
      };
      const idArr = Array.from(mergedIds);
      idArr.forEach(id => queriedPointIds.add(id));
      for (let i = 0; i < idArr.length; i += BATCH_LIMIT) {
        groupTasks.push({ group: mergedGroup, batchIds: idArr.slice(i, i + BATCH_LIMIT), targetGroups: active });
      }
    }
  }

  // B. 合并同步长的多日 curve 查询为分片请求（例如 31 天月报按 900s 仅需 2 次请求、按 3600s 仅需 1 次请求）
  for (const [pace, list] of curveGroupsByPace.entries()) {
    if (list.length < 3) {
      for (const g of list) {
        const idArr = Array.from(g.ids);
        idArr.forEach(id => queriedPointIds.add(id));
        for (let i = 0; i < idArr.length; i += BATCH_LIMIT) {
          groupTasks.push({ group: g, batchIds: idArr.slice(i, i + BATCH_LIMIT) });
        }
      }
      continue;
    }

    let minMs = Infinity;
    let maxMs = -Infinity;
    const allIds = new Set<number>();
    for (const g of list) {
      const sMs = parseLocalMs(g.startStr);
      const eMs = parseLocalMs(g.endStr);
      if (sMs > 0 && sMs < minMs) minMs = sMs;
      if (eMs > 0 && eMs > maxMs) maxMs = eMs;
      g.ids.forEach(id => {
        allIds.add(id);
        queriedPointIds.add(id);
      });
    }

    const totalDays = Math.max(1, (maxMs - minMs) / 86400000);
    // 确保单片点数 <= ~1500，规避后台单次点数截断上限
    const maxDaysPerChunk = pace >= 3600 ? 31 : pace >= 900 ? 15 : pace >= 300 ? 5 : 1;
    if (totalDays <= 35 && isFinite(minMs) && isFinite(maxMs)) {
      const chunkMs = maxDaysPerChunk * 86400000;
      const chunkCollector = new Map<number, { ok: boolean; msg: string; points: ScadaHistorySamplePoint[] }>();
      const chunkTasks: Array<{ group: QueryGroup; batchIds: number[] }> = [];

      for (let cs = minMs; cs <= maxMs; cs += chunkMs) {
        const ce = Math.min(maxMs, cs + chunkMs - 1000);
        const csStr = formatDateTimeStr(new Date(cs));
        const ceStr = formatDateTimeStr(new Date(ce));
        const chunkGroup: QueryGroup = {
          key: `curve_chunk|${pace}|${csStr}|${ceStr}`,
          mode: 'curve',
          timePace: pace,
          startStr: csStr,
          endStr: ceStr,
          ids: allIds
        };
        const idArr = Array.from(allIds);
        for (let i = 0; i < idArr.length; i += BATCH_LIMIT) {
          chunkTasks.push({ group: chunkGroup, batchIds: idArr.slice(i, i + BATCH_LIMIT) });
        }
      }

      // 执行分片拉取并拼接到各子组缓存
      const CONCURRENCY = 3;
      for (let i = 0; i < chunkTasks.length; i += CONCURRENCY) {
        if (signal?.aborted) break;
        const slice = chunkTasks.slice(i, i + CONCURRENCY);
        await Promise.all(
          slice.map(async task => {
            totalRequests++;
            const res = await queryScadaHistorySample({
              ids: task.batchIds,
              start_time: task.group.startStr,
              end_time: task.group.endStr,
              mode: 'curve',
              time_pace: task.group.timePace,
              timeout_ms: 25000,
              signal
            });
            if (res.aborted) return;

            const returnedIds = new Set<number>();
            for (const s of res.series || []) {
              const pid = Number(s.id);
              returnedIds.add(pid);
              const prev = chunkCollector.get(pid);
              const pts = Array.isArray(s.points) ? s.points : [];
              if (!prev) {
                chunkCollector.set(pid, { ok: s.ok, msg: s.msg || '', points: [...pts] });
              } else {
                prev.ok = prev.ok || s.ok;
                if (!prev.msg && s.msg) prev.msg = s.msg;
                prev.points.push(...pts);
              }
              if (!s.ok && !diagMap.has(pid)) {
                diagMap.set(pid, s.msg || '未配置历史采样');
              }
            }
            for (const pid of task.batchIds) {
              if (!returnedIds.has(pid) && !chunkCollector.has(pid)) {
                const msg = res.error || '查询未返回该测点';
                chunkCollector.set(pid, { ok: false, msg, points: [] });
                if (!diagMap.has(pid)) diagMap.set(pid, msg);
              }
            }
          })
        );
      }

      // 将拼接后的月/长周期曲线精确按子组起止时间戳切片写入 seriesCache
      for (const [pid, collected] of chunkCollector.entries()) {
        collected.points.sort((a, b) => (a.timestamp || parseLocalMs(a.time)) - (b.timestamp || parseLocalMs(b.time)));
        for (const subG of list) {
          if (!subG.ids.has(pid)) continue;
          const sMs = parseLocalMs(subG.startStr);
          const eMs = parseLocalMs(subG.endStr);
          const sliced = collected.points.filter(p => {
            const pm = p.time ? parseLocalMs(p.time) : (p.timestamp || 0) * 1000;
            return pm >= sMs && pm <= eMs;
          });
          seriesCache.set(`${subG.key}|${pid}`, {
            ok: collected.ok,
            msg: collected.msg,
            points: sliced
          });
        }
      }
    } else {
      for (const g of list) {
        const idArr = Array.from(g.ids);
        for (let i = 0; i < idArr.length; i += BATCH_LIMIT) {
          groupTasks.push({ group: g, batchIds: idArr.slice(i, i + BATCH_LIMIT) });
        }
      }
    }
  }

  for (const g of commonGroups) {
    const idArr = Array.from(g.ids);
    idArr.forEach(id => queriedPointIds.add(id));
    for (let i = 0; i < idArr.length; i += BATCH_LIMIT) {
      groupTasks.push({ group: g, batchIds: idArr.slice(i, i + BATCH_LIMIT) });
    }
  }

  // 串行/适度并发拉取，保护凝思 MySQL 历史库
  const CONCURRENCY = 3;
  for (let i = 0; i < groupTasks.length; i += CONCURRENCY) {
    if (signal?.aborted) break;
    const slice = groupTasks.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async task => {
        totalRequests++;
        const res = await queryScadaHistorySample({
          ids: task.batchIds,
          start_time: task.group.startStr,
          end_time: task.group.endStr,
          mode: task.group.mode,
          time_pace: task.group.mode === 'curve' ? task.group.timePace : undefined,
          timeout_ms: 25000,
          signal
        });
        if (res.aborted) return;

        const returnedIds = new Set<number>();
        for (const s of res.series || []) {
          const pid = Number(s.id);
          returnedIds.add(pid);
          const entryVal = {
            ok: s.ok,
            msg: s.msg || '',
            points: Array.isArray(s.points) ? s.points : []
          };
          if (task.targetGroups && task.targetGroups.length > 0) {
            for (const tg of task.targetGroups) {
              if (tg.ids.has(pid)) {
                seriesCache.set(`${tg.key}|${pid}`, entryVal);
              }
            }
          } else {
            seriesCache.set(`${task.group.key}|${pid}`, entryVal);
          }
          if (!s.ok && !diagMap.has(pid)) {
            diagMap.set(pid, s.msg || '未配置历史采样');
          }
        }
        // 处理整批失败时未返回 series 的情况
        for (const pid of task.batchIds) {
          if (!returnedIds.has(pid)) {
            const msg = res.error || '查询未返回该测点';
            const missVal = { ok: false, msg, points: [] };
            if (task.targetGroups && task.targetGroups.length > 0) {
              for (const tg of task.targetGroups) {
                if (tg.ids.has(pid) && !seriesCache.has(`${tg.key}|${pid}`)) {
                  seriesCache.set(`${tg.key}|${pid}`, missVal);
                }
              }
            } else if (!seriesCache.has(`${task.group.key}|${pid}`)) {
              seriesCache.set(`${task.group.key}|${pid}`, missVal);
            }
            if (!diagMap.has(pid)) diagMap.set(pid, msg);
          }
        }
      })
    );
  }

  interface PreparedSeries {
    ok: boolean;
    valid: Array<{ pt: ScadaHistorySamplePoint; num: number; ms: number }>;
    prefix16Map: Map<string, number | null>;
  }
  const preparedSeriesCache = new Map<string, PreparedSeries>();

  const getPreparedSeries = (gKey: string): PreparedSeries | null => {
    const cached = preparedSeriesCache.get(gKey);
    if (cached) return cached;
    const entry = seriesCache.get(gKey);
    if (!entry) return null;
    if (!entry.ok) {
      const fail: PreparedSeries = { ok: false, valid: [], prefix16Map: new Map() };
      preparedSeriesCache.set(gKey, fail);
      return fail;
    }
    const valid: Array<{ pt: ScadaHistorySamplePoint; num: number; ms: number }> = [];
    const prefix16Map = new Map<string, number | null>();
    for (const p of entry.points) {
      if (p.time) {
        const key16 = p.time.slice(0, 16);
        if (!prefix16Map.has(key16)) {
          prefix16Map.set(key16, p.is_null || p.value === null || p.value === undefined ? null : Number(p.value));
        }
      }
      if (!p.is_null && p.value !== null && p.value !== undefined) {
        const num = Number(p.value);
        if (!isNaN(num)) {
          const ms = p.time ? parseLocalMs(p.time) : (p.timestamp || 0) * 1000;
          valid.push({ pt: p, num, ms });
        }
      }
    }
    const prepared: PreparedSeries = { ok: true, valid, prefix16Map };
    preparedSeriesCache.set(gKey, prepared);
    return prepared;
  };

  // 查找时刻匹配点（O(1) 精确匹配或邻近 2 分钟容差匹配）
  const pickPointValueAtTime = (prep: PreparedSeries, target?: string): number | null => {
    const valid = prep.valid;
    if (valid.length === 0) return null;

    if (!target || target === 'END') {
      return valid[valid.length - 1].num;
    }
    if (target === 'START') {
      return valid[0].num;
    }

    // 精确时间字符串前 16 位匹配 ("YYYY-MM-DD HH:MM")
    const prefix16 = target.slice(0, 16);
    if (prep.prefix16Map.has(prefix16)) {
      return prep.prefix16Map.get(prefix16) ?? null;
    }

    // 若未精确对齐，在 120s 容差内取最近有效采样点
    const targetMs = parseLocalMs(target);
    if (targetMs > 0) {
      let bestNum: number | null = null;
      let bestDiff = Infinity;
      for (const item of valid) {
        const diff = Math.abs(item.ms - targetMs);
        if (diff <= 120_000 && diff < bestDiff) {
          bestDiff = diff;
          bestNum = item.num;
        }
      }
      return bestNum;
    }
    return null;
  };

  // 第三步：带循环引用保护的公式求值
  const evalCache = new Map<string, { val: number | string | boolean | null; err?: string }>();
  const visiting = new Set<string>();

  const formatCellDisplay = (val: number | string | boolean | null, style: CellStyle, err?: string): string => {
    if (err) return err;
    if (val === null || val === undefined) return '--';
    if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
    if (typeof val === 'number') {
      if (isNaN(val) || !isFinite(val)) return '#NUM!';
      if (typeof style.decimals === 'number') {
        return val.toFixed(style.decimals);
      }
      if (Math.abs(val) > 0 && Math.abs(val) < 0.01) return val.toFixed(4);
      if (Number.isInteger(val)) return String(val);
      return Number(val.toFixed(3)).toString();
    }
    return String(val);
  };

  const evaluateScadaCall = (desc: ScadaCallDescriptor): { val: number | string | null; err?: string } => {
    if (desc.invalidDay) return { val: null };
    const gKey = `${desc.mode}|${desc.mode === 'curve' ? desc.timePace : 0}|${desc.startStr}|${desc.endStr}|${desc.pointId}`;
    const prep = getPreparedSeries(gKey);
    if (!prep || !prep.ok) return { val: null };

    const valid = prep.valid;
    const isMultiDaySpan = desc.startStr.slice(0, 10) !== desc.endStr.slice(0, 10);

    switch (desc.funcName) {
      case 'YC':
      case 'HIST':
      case 'DD':
        return { val: pickPointValueAtTime(prep, desc.targetTimestampStr) };

      case 'DD_INC': {
        if (valid.length < 2) {
          return { val: null };
        }
        const diff = valid[valid.length - 1].num - valid[0].num;
        return { val: diff >= 0 ? diff : null };
      }

      case 'MAX_PT': {
        if (valid.length === 0) return { val: null };
        let maxVal = valid[0].num;
        for (let i = 1; i < valid.length; i++) {
          if (valid[i].num > maxVal) maxVal = valid[i].num;
        }
        return { val: maxVal };
      }

      case 'MAX_TIME': {
        if (valid.length === 0) return { val: '--' };
        let best = valid[0];
        for (let i = 1; i < valid.length; i++) {
          if (valid[i].num > best.num) best = valid[i];
        }
        const t = best.pt.time;
        if (!t) return { val: '--' };
        if (isMultiDaySpan) {
          return { val: t.length >= 16 ? t.slice(5, 16) : t };
        }
        return { val: t.length >= 19 ? t.slice(11, 19) : t };
      }

      case 'MIN_PT': {
        if (valid.length === 0) return { val: null };
        let minVal = valid[0].num;
        for (let i = 1; i < valid.length; i++) {
          if (valid[i].num < minVal) minVal = valid[i].num;
        }
        return { val: minVal };
      }

      case 'MIN_TIME': {
        if (valid.length === 0) return { val: '--' };
        let best = valid[0];
        for (let i = 1; i < valid.length; i++) {
          if (valid[i].num < best.num) best = valid[i];
        }
        const t = best.pt.time;
        if (!t) return { val: '--' };
        if (isMultiDaySpan) {
          return { val: t.length >= 16 ? t.slice(5, 16) : t };
        }
        return { val: t.length >= 19 ? t.slice(11, 19) : t };
      }

      case 'AVG_PT': {
        if (valid.length === 0) return { val: null };
        let sum = 0;
        for (let i = 0; i < valid.length; i++) {
          sum += valid[i].num;
        }
        return { val: sum / valid.length };
      }

      case 'COUNT_PT':
        return { val: valid.length };

      case 'PEAK_VALLEY_DIFF': {
        if (valid.length === 0) return { val: null };
        let maxVal = valid[0].num;
        let minVal = valid[0].num;
        for (let i = 1; i < valid.length; i++) {
          const v = valid[i].num;
          if (v > maxVal) maxVal = v;
          if (v < minVal) minVal = v;
        }
        return { val: maxVal - minVal };
      }

      case 'LOAD_RATE': {
        if (valid.length === 0) return { val: null };
        if (desc.ratedCapacity === undefined || isNaN(desc.ratedCapacity) || desc.ratedCapacity <= 0) {
          return { val: null, err: '#DIV/0!' };
        }
        let sum = 0;
        for (let i = 0; i < valid.length; i++) {
          sum += valid[i].num;
        }
        return { val: (sum / valid.length / desc.ratedCapacity) * 100 };
      }

      case 'PASS_RATE': {
        if (valid.length === 0) return { val: null };
        let pass = 0;
        for (let i = 0; i < valid.length; i++) {
          const v = valid[i].num;
          const okLow = desc.lowerLimit === undefined || v >= desc.lowerLimit;
          const okHigh = desc.upperLimit === undefined || v <= desc.upperLimit;
          if (okLow && okHigh) pass++;
        }
        return { val: (pass / valid.length) * 100 };
      }

      case 'OVER_LIMIT_CNT': {
        if (valid.length === 0) return { val: null };
        let over = 0;
        for (let i = 0; i < valid.length; i++) {
          const v = valid[i].num;
          const below = desc.lowerLimit !== undefined && v < desc.lowerLimit;
          const above = desc.upperLimit !== undefined && v > desc.upperLimit;
          if (below || above) over++;
        }
        return { val: over };
      }

      default:
        return { val: null };
    }
  };

  const evalCell = (r: number, c: number): { val: number | string | boolean | null; err?: string } => {
    const k = cellKey(r, c);
    if (evalCache.has(k)) return evalCache.get(k)!;
    if (visiting.has(k)) return { val: null, err: '#CYCLE!' };

    const cell = doc.cells[k];
    if (!cell || cell.raw === '') {
      const emptyRes = { val: null };
      evalCache.set(k, emptyRes);
      return emptyRes;
    }

    const raw = cell.raw.trim();
    if (!raw.startsWith('=')) {
      const asNum = Number(raw);
      const val = raw !== '' && !isNaN(asNum) && !/^0\d/.test(raw) ? asNum : raw;
      const litRes = { val };
      evalCache.set(k, litRes);
      return litRes;
    }

    if (parseErrors.has(k)) {
      const errRes = { val: null, err: '#SYNTAX!' };
      evalCache.set(k, errRes);
      return errRes;
    }

    const ast = parsedAstMap.get(k)!;
    visiting.add(k);
    let out: { val: number | string | boolean | null; err?: string };
    try {
      out = evalAst(ast, r, c);
    } catch (e: any) {
      out = { val: null, err: e?.message || '#ERR!' };
    }
    visiting.delete(k);
    evalCache.set(k, out);
    return out;
  };

  const expandRangeValues = (startRef: string, endRef: string): Array<number | string | boolean | null> => {
    const p1 = parseCellRef(startRef);
    const p2 = parseCellRef(endRef);
    if (!p1 || !p2) throw new Error('#REF!');
    const rMin = Math.min(p1.row, p2.row);
    const rMax = Math.max(p1.row, p2.row);
    const cMin = Math.min(p1.col, p2.col);
    const cMax = Math.max(p1.col, p2.col);
    const list: Array<number | string | boolean | null> = [];
    for (let rr = rMin; rr <= rMax; rr++) {
      for (let cc = cMin; cc <= cMax; cc++) {
        const res = evalCell(rr, cc);
        if (res.err) throw new Error(res.err);
        list.push(res.val);
      }
    }
    return list;
  };

  const evalArgsFlatNumbers = (args: AstNode[], r: number, c: number): number[] => {
    const nums: number[] = [];
    for (const arg of args) {
      if (arg.kind === 'range') {
        const vals = expandRangeValues(arg.start, arg.end);
        vals.forEach(v => {
          if (typeof v === 'number' && !isNaN(v)) nums.push(v);
        });
      } else {
        const res = evalAst(arg, r, c);
        if (res.err) throw new Error(res.err);
        if (typeof res.val === 'number' && !isNaN(res.val)) nums.push(res.val);
      }
    }
    return nums;
  };

  const evalAst = (node: AstNode, r: number, c: number): { val: number | string | boolean | null; err?: string } => {
    switch (node.kind) {
      case 'number':
        return { val: node.value };
      case 'string':
        return { val: node.value };
      case 'bool':
        return { val: node.value };
      case 'cell': {
        const parsed = parseCellRef(node.ref);
        if (!parsed) return { val: null, err: '#REF!' };
        return evalCell(parsed.row, parsed.col);
      }
      case 'range':
        return { val: null, err: '#VALUE!' };
      case 'unary': {
        const inner = evalAst(node.arg, r, c);
        if (inner.err) return inner;
        if (inner.val === null) return { val: null };
        const num = Number(inner.val);
        if (isNaN(num)) return { val: null, err: '#VALUE!' };
        return { val: node.op === '-' ? -num : num };
      }
      case 'binary': {
        const L = evalAst(node.left, r, c);
        if (L.err) return L;
        const R = evalAst(node.right, r, c);
        if (R.err) return R;

        if (node.op === '&') {
          const sL = L.val === null ? '' : String(L.val);
          const sR = R.val === null ? '' : String(R.val);
          return { val: sL + sR };
        }

        if (['=', '==', '!=', '<>', '>', '<', '>=', '<='].includes(node.op)) {
          const lv = L.val;
          const rv = R.val;
          if (node.op === '=' || node.op === '==') return { val: lv == rv };
          if (node.op === '!=' || node.op === '<>') return { val: lv != rv };
          if (lv === null || rv === null) return { val: false };
          const ln = Number(lv);
          const rn = Number(rv);
          if (!isNaN(ln) && !isNaN(rn)) {
            if (node.op === '>') return { val: ln > rn };
            if (node.op === '<') return { val: ln < rn };
            if (node.op === '>=') return { val: ln >= rn };
            if (node.op === '<=') return { val: ln <= rn };
          }
          const ls = String(lv);
          const rs = String(rv);
          if (node.op === '>') return { val: ls > rs };
          if (node.op === '<') return { val: ls < rs };
          if (node.op === '>=') return { val: ls >= rs };
          return { val: ls <= rs };
        }

        // 算术运算：任意一侧缺测 (null) 时保持 null (--), 绝不将缺失采样当成 0 污染差值
        if (L.val === null || R.val === null) return { val: null };
        const ln = Number(L.val);
        const rn = Number(R.val);
        if (isNaN(ln) || isNaN(rn)) return { val: null, err: '#VALUE!' };

        if (node.op === '+') return { val: ln + rn };
        if (node.op === '-') return { val: ln - rn };
        if (node.op === '*') return { val: ln * rn };
        if (node.op === '/') {
          if (rn === 0) return { val: null, err: '#DIV/0!' };
          return { val: ln / rn };
        }
        if (node.op === '^') return { val: Math.pow(ln, rn) };
        return { val: null, err: '#OP!' };
      }
      case 'call': {
        const fn = node.name;
        if (SCADA_FUNC_NAMES.has(fn)) {
          const desc = buildScadaDescriptor(fn, node.args, r, c, doc.cells, ctx);
          if (!desc) return { val: null, err: '#ARG!' };
          // 允许 LOAD_RATE / PASS_RATE / OVER_LIMIT_CNT 阈值引用单元格（如 $B$3）
          if (fn === 'LOAD_RATE' && node.args[1]) {
            const capRes = evalAst(node.args[1], r, c);
            if (capRes.err) return capRes;
            const n = Number(capRes.val);
            if (!isNaN(n)) desc.ratedCapacity = n;
          }
          if ((fn === 'PASS_RATE' || fn === 'OVER_LIMIT_CNT')) {
            if (node.args[1]) {
              const lRes = evalAst(node.args[1], r, c);
              if (lRes.err) return lRes;
              const ln = Number(lRes.val);
              if (!isNaN(ln)) desc.lowerLimit = ln;
            }
            if (node.args[2]) {
              const hRes = evalAst(node.args[2], r, c);
              if (hRes.err) return hRes;
              const hn = Number(hRes.val);
              if (!isNaN(hn)) desc.upperLimit = hn;
            }
          }
          return evaluateScadaCall(desc);
        }

        if (fn === 'DAYS_IN_MONTH') {
          let targetStr = ctx.baseDate || '';
          if (node.args[0]) {
            const argRes = evalAst(node.args[0], r, c);
            if (argRes.err) return argRes;
            if (argRes.val !== null && argRes.val !== undefined) targetStr = String(argRes.val);
          }
          const m = targetStr.match(/(\d{4})[-/](\d{1,2})/);
          if (m) {
            return { val: daysInYearMonth(Number(m[1]), Number(m[2])) };
          }
          const now = new Date();
          return { val: daysInYearMonth(now.getFullYear(), now.getMonth() + 1) };
        }

        if (fn === 'PERIOD_TEXT') {
          return { val: ctx.periodLabel || ctx.baseDate || '' };
        }

        if (fn === 'IFERROR') {
          if (node.args.length < 2) return { val: null, err: '#ARG!' };
          const primary = evalAst(node.args[0], r, c);
          if (primary.err || primary.val === null) {
            return evalAst(node.args[1], r, c);
          }
          return primary;
        }

        if (fn === 'NZ') {
          if (node.args.length < 1) return { val: 0 };
          const primary = evalAst(node.args[0], r, c);
          if (primary.err) return primary;
          if (primary.val === null || primary.val === '') {
            if (node.args[1]) return evalAst(node.args[1], r, c);
            return { val: 0 };
          }
          return primary;
        }

        if (fn === 'IF') {
          if (node.args.length < 2) return { val: null, err: '#ARG!' };
          const cond = evalAst(node.args[0], r, c);
          if (cond.err) return cond;
          if (Boolean(cond.val)) {
            return evalAst(node.args[1], r, c);
          }
          return node.args[2] ? evalAst(node.args[2], r, c) : { val: '' };
        }

        if (fn === 'AND' || fn === 'OR') {
          const bools: boolean[] = [];
          for (const a of node.args) {
            const res = evalAst(a, r, c);
            if (res.err) return res;
            bools.push(Boolean(res.val));
          }
          return { val: fn === 'AND' ? bools.every(Boolean) : bools.some(Boolean) };
        }

        if (fn === 'SUM') {
          const nums = evalArgsFlatNumbers(node.args, r, c);
          return { val: nums.reduce((a, b) => a + b, 0) };
        }
        if (fn === 'AVERAGE' || fn === 'AVG') {
          const nums = evalArgsFlatNumbers(node.args, r, c);
          if (nums.length === 0) return { val: null };
          return { val: nums.reduce((a, b) => a + b, 0) / nums.length };
        }
        if (fn === 'MAX') {
          const nums = evalArgsFlatNumbers(node.args, r, c);
          if (nums.length === 0) return { val: null };
          return { val: Math.max(...nums) };
        }
        if (fn === 'MIN') {
          const nums = evalArgsFlatNumbers(node.args, r, c);
          if (nums.length === 0) return { val: null };
          return { val: Math.min(...nums) };
        }
        if (fn === 'COUNT') {
          const nums = evalArgsFlatNumbers(node.args, r, c);
          return { val: nums.length };
        }
        if (fn === 'COUNTA') {
          let cnt = 0;
          for (const a of node.args) {
            if (a.kind === 'range') {
              const vals = expandRangeValues(a.start, a.end);
              cnt += vals.filter(v => v !== null && v !== '').length;
            } else {
              const res = evalAst(a, r, c);
              if (res.err) return res;
              if (res.val !== null && res.val !== '') cnt++;
            }
          }
          return { val: cnt };
        }

        if (fn === 'ABS' || fn === 'SQRT' || fn === 'FLOOR' || fn === 'CEIL') {
          if (node.args.length < 1) return { val: null, err: '#ARG!' };
          const res = evalAst(node.args[0], r, c);
          if (res.err) return res;
          if (res.val === null) return { val: null };
          const n = Number(res.val);
          if (isNaN(n)) return { val: null, err: '#VALUE!' };
          if (fn === 'ABS') return { val: Math.abs(n) };
          if (fn === 'SQRT') return n < 0 ? { val: null, err: '#NUM!' } : { val: Math.sqrt(n) };
          if (fn === 'FLOOR') return { val: Math.floor(n) };
          return { val: Math.ceil(n) };
        }

        if (fn === 'ROUND') {
          if (node.args.length < 1) return { val: null, err: '#ARG!' };
          const res = evalAst(node.args[0], r, c);
          if (res.err) return res;
          if (res.val === null) return { val: null };
          const n = Number(res.val);
          const digits = node.args[1] ? Number(evalAst(node.args[1], r, c).val ?? 2) : 2;
          if (isNaN(n) || isNaN(digits)) return { val: null, err: '#VALUE!' };
          const factor = Math.pow(10, Math.max(0, Math.min(8, Math.round(digits))));
          return { val: Math.round(n * factor) / factor };
        }

        if (fn === 'POW' || fn === 'MOD') {
          if (node.args.length < 2) return { val: null, err: '#ARG!' };
          const a = evalAst(node.args[0], r, c);
          const b = evalAst(node.args[1], r, c);
          if (a.err) return a;
          if (b.err) return b;
          if (a.val === null || b.val === null) return { val: null };
          const an = Number(a.val);
          const bn = Number(b.val);
          if (isNaN(an) || isNaN(bn)) return { val: null, err: '#VALUE!' };
          if (fn === 'POW') return { val: Math.pow(an, bn) };
          return bn === 0 ? { val: null, err: '#DIV/0!' } : { val: an % bn };
        }

        return { val: null, err: `#NAME?(${fn})` };
      }
    }
  };

  // 第四步：生成整张表的 EvaluatedCell 结果
  const outCells: Record<string, EvaluatedCell> = {};
  for (let r = 0; r < doc.rowCount; r++) {
    for (let c = 0; c < doc.colCount; c++) {
      const k = cellKey(r, c);
      const cell = doc.cells[k];
      const raw = cell?.raw ?? '';
      const style: CellStyle = { border: true, fontSize: 12, align: 'center', vAlign: 'middle', ...(cell?.style || {}) };

      if (!raw) {
        outCells[k] = { raw: '', value: null, displayText: '', isFormula: false, style };
        continue;
      }

      if (!raw.trim().startsWith('=')) {
        const num = Number(raw.trim());
        const isNum = raw.trim() !== '' && !isNaN(num) && !/^0\d/.test(raw.trim());
        outCells[k] = {
          raw,
          value: isNum ? num : raw,
          displayText: isNum && typeof style.decimals === 'number' ? num.toFixed(style.decimals) : raw,
          isFormula: false,
          style
        };
        continue;
      }

      const evaluated = evalCell(r, c);
      outCells[k] = {
        raw,
        value: evaluated.val,
        displayText: formatCellDisplay(evaluated.val, style, evaluated.err),
        error: evaluated.err,
        isFormula: true,
        style
      };
    }
  }

  return {
    cells: outCells,
    diagnostics: Array.from(diagMap.entries()).map(([pointId, message]) => ({ pointId, message })),
    totalRequests,
    totalPointsQueried: queriedPointIds.size,
    costMs: Math.round(performance.now() - t0)
  };
}

/**
 * 仅在本地执行静态内容渲染（不发起历史采样查询）
 * 用于默认进入运行预览界面时的展示，直到用户点击“召唤数据”才计算公式
 */
export function evaluateStaticPreview(doc: ReportTemplateDoc): Record<string, EvaluatedCell> {
  const out: Record<string, EvaluatedCell> = {};
  for (let r = 0; r < doc.rowCount; r++) {
    for (let c = 0; c < doc.colCount; c++) {
      const k = cellKey(r, c);
      const cell = doc.cells[k];
      const raw = cell?.raw ?? '';
      const style: CellStyle = { border: true, fontSize: 12, align: 'center', vAlign: 'middle', ...(cell?.style || {}) };

      if (!raw) {
        out[k] = { raw: '', value: null, displayText: '', isFormula: false, style };
        continue;
      }

      const trimmed = raw.trim();
      if (!trimmed.startsWith('=')) {
        const num = Number(trimmed);
        const isNum = trimmed !== '' && !isNaN(num) && !/^0\d/.test(trimmed);
        out[k] = {
          raw,
          value: isNum ? num : raw,
          displayText: isNum && typeof style.decimals === 'number' ? num.toFixed(style.decimals) : raw,
          isFormula: false,
          style
        };
        continue;
      }

      try {
        parseExpression(trimmed.slice(1));
      } catch (err: any) {
        out[k] = {
          raw,
          value: null,
          displayText: '#SYNTAX!',
          error: err?.message || '语法错误',
          isFormula: true,
          style
        };
        continue;
      }

      out[k] = {
        raw,
        value: null,
        displayText: '--',
        isFormula: true,
        style
      };
    }
  }
  return out;
}

// ============================================================================
// 6. 预置可自由二次编辑的深瑞 PRS-7000 报表样板库 (自动提取真实测点ID)
// ============================================================================
export interface ExtractedConfigPoint {
  id: number;
  category: 'yc' | 'dd';
  name: string;
  unit: string;
  devName: string;
  bayName: string;
  facName: string;
}

export function extractPointsFromFacilities(facilities: ScadaFacilityNode[]): ExtractedConfigPoint[] {
  const list: ExtractedConfigPoint[] = [];
  for (const fac of facilities || []) {
    const facName = fac.fac_name || fac.name || '厂站';
    for (const bay of fac.bays || []) {
      const bayName = bay.bay_name || bay.name || '间隔';
      for (const dev of bay.devices || bay.cb_devices || []) {
        const devName = dev.dev_name || dev.name || '装置';
        for (const yc of dev.yc_list || dev.yc_points || []) {
          if (yc.id) {
            list.push({ id: Number(yc.id), category: 'yc', name: yc.name || `YC_${yc.id}`, unit: yc.unit || '', devName, bayName, facName });
          }
        }
        for (const dd of dev.dd_list || dev.dd_points || []) {
          if (dd.id) {
            list.push({ id: Number(dd.id), category: 'dd', name: dd.name || `DD_${dd.id}`, unit: dd.unit || 'kWh', devName, bayName, facName });
          }
        }
      }
    }
  }
  return list;
}

export type StarterTemplateKey =
  | 'blank'
  | 'yc-hourly'
  | 'dd-hourly'
  | 'extreme-summary'
  | 'yc-monthly'
  | 'dd-monthly'
  | 'voltage-monthly';

export function buildStarterTemplate(key: StarterTemplateKey, facilities: ScadaFacilityNode[]): ReportTemplateDoc {
  const allPts = extractPointsFromFacilities(facilities);
  const ycPts = allPts.filter(p => p.category === 'yc');
  const ddPts = allPts.filter(p => p.category === 'dd');
  const stationTitle = facilities?.[0]?.fac_name || facilities?.[0]?.name || '变电站监控系统';

  if (key === 'blank') {
    const rowCount = 20;
    const colCount = 8;
    const cells: Record<string, CellData> = {
      '0,0': {
        raw: `${stationTitle} 自定义统计报表`,
        style: { bold: true, fontSize: 16, align: 'center', border: false }
      },
      '1,0': {
        raw: '遥测 / 电度运行统计报表',
        style: { fontSize: 11, align: 'center', border: false, color: '#1e293b' }
      }
    };
    return {
      id: 'starter_blank',
      name: '空白自由表格',
      rowCount,
      colCount,
      colWidths: Array(colCount).fill(120),
      rowHeights: [38, 24, ...Array(rowCount - 2).fill(28)],
      cells,
      merges: [
        { startRow: 0, startCol: 0, endRow: 0, endCol: 7 },
        { startRow: 1, startCol: 0, endRow: 1, endCol: 7 }
      ],
      defaultTimePace: 3600
    };
  }

  if (key === 'yc-hourly') {
    const pick = ycPts.slice(0, 5);
    const hasCustomTotal = pick.length >= 2;
    const colCount = Math.max(4, 1 + pick.length + (hasCustomTotal ? 1 : 0));
    const rowCount = 31; // 0:标题, 1:副标题, 2:表头, 3..26: 00:00~23:00, 27:最大值, 28:最大时刻, 29:最小值, 30:平均值
    const cells: Record<string, CellData> = {};

    cells['0,0'] = {
      raw: `${stationTitle} 遥测整点运行日报表`,
      style: { bold: true, fontSize: 16, align: 'center', border: false }
    };
    cells['1,0'] = {
      raw: '遥测整点采样数据及日极值均值统计',
      style: { fontSize: 11, align: 'center', border: false, color: '#1e293b' }
    };

    cells['2,0'] = {
      raw: '整点时刻',
      style: { bold: true, align: 'center', bgColor: '#eae4d6', fontSize: 12 }
    };

    pick.forEach((pt, idx) => {
      const c = 1 + idx;
      cells[`2,${c}`] = {
        raw: `${pt.name}${pt.unit ? ` (${pt.unit})` : ''}`,
        style: { bold: true, align: 'center', bgColor: '#eae4d6', fontSize: 12 }
      };
      for (let h = 0; h < 24; h++) {
        const r = 3 + h;
        cells[`${r},${c}`] = {
          raw: `=YC(${pt.id}, "@ROW")`,
          style: { align: 'center', decimals: 2 }
        };
      }
      cells[`27,${c}`] = { raw: `=MAX_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c', decimals: 2 } };
      cells[`28,${c}`] = { raw: `=MAX_TIME(${pt.id})`, style: { align: 'center', bgColor: '#fffbeb', color: '#1e293b' } };
      cells[`29,${c}`] = { raw: `=MIN_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#f0f9ff', color: '#0369a1', decimals: 2 } };
      cells[`30,${c}`] = { raw: `=AVG_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2 } };
    });

    if (hasCustomTotal) {
      const sumCol = 1 + pick.length;
      const firstColLetter = colIndexToLetter(1);
      const lastColLetter = colIndexToLetter(pick.length);
      cells[`2,${sumCol}`] = {
        raw: '横向合计 (公式列)',
        style: { bold: true, align: 'center', bgColor: '#e0f2fe', color: '#0369a1', fontSize: 12 }
      };
      for (let h = 0; h < 24; h++) {
        const r = 3 + h;
        cells[`${r},${sumCol}`] = {
          raw: `=SUM(${firstColLetter}${r + 1}:${lastColLetter}${r + 1})`,
          style: { align: 'center', bold: true, decimals: 2, color: '#0c4a6e' }
        };
      }
      const sumLetter = colIndexToLetter(sumCol);
      cells[`27,${sumCol}`] = { raw: `=MAX(${sumLetter}4:${sumLetter}27)`, style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c', decimals: 2 } };
      cells[`28,${sumCol}`] = { raw: '--', style: { align: 'center', bgColor: '#fffbeb', color: '#334155' } };
      cells[`29,${sumCol}`] = { raw: `=MIN(${sumLetter}4:${sumLetter}27)`, style: { bold: true, align: 'center', bgColor: '#f0f9ff', color: '#0369a1', decimals: 2 } };
      cells[`30,${sumCol}`] = { raw: `=AVERAGE(${sumLetter}4:${sumLetter}27)`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2 } };
    }

    for (let h = 0; h < 24; h++) {
      cells[`${3 + h},0`] = {
        raw: `${pad2(h)}:00`,
        style: { bold: true, align: 'center', bgColor: '#f8fafc' }
      };
    }
    cells['27,0'] = { raw: '日最大值', style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c' } };
    cells['28,0'] = { raw: '最大时刻', style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#1e293b' } };
    cells['29,0'] = { raw: '日最小值', style: { bold: true, align: 'center', bgColor: '#f0f9ff', color: '#0369a1' } };
    cells['30,0'] = { raw: '日平均值', style: { bold: true, align: 'center', bgColor: '#f1f5f9' } };

    return {
      id: 'starter_yc_hourly',
      name: '遥测整点运行日报 (样板)',
      rowCount,
      colCount,
      colWidths: [104, ...Array(colCount - 1).fill(150)],
      rowHeights: [42, 26, 34, ...Array(rowCount - 3).fill(28)],
      cells,
      merges: [
        { startRow: 0, startCol: 0, endRow: 0, endCol: colCount - 1 },
        { startRow: 1, startCol: 0, endRow: 1, endCol: colCount - 1 }
      ],
      defaultTimePace: 3600
    };
  }

  if (key === 'dd-hourly') {
    const pick = ddPts.slice(0, 3);
    const colCount = Math.max(5, 1 + pick.length * 2 + (pick.length > 0 ? 1 : 0));
    const rowCount = 29; // 0:标题, 1:副标题, 2:分组头, 3:子头, 4..27: 00:00~23:00, 28:累计
    const cells: Record<string, CellData> = {};
    const merges: MergeRange[] = [
      { startRow: 0, startCol: 0, endRow: 0, endCol: colCount - 1 },
      { startRow: 1, startCol: 0, endRow: 1, endCol: colCount - 1 },
      { startRow: 2, startCol: 0, endRow: 3, endCol: 0 }
    ];

    cells['0,0'] = {
      raw: `${stationTitle} 分时电度与电量核算报表`,
      style: { bold: true, fontSize: 16, align: 'center', border: false }
    };
    cells['1,0'] = {
      raw: '分时表底码示值与时段净电量统计',
      style: { fontSize: 11, align: 'center', border: false, color: '#1e293b' }
    };
    cells['2,0'] = { raw: '时刻', style: { bold: true, align: 'center', bgColor: '#eae4d6' } };

    const incColLetters: string[] = [];
    pick.forEach((pt, idx) => {
      const cBase = 1 + idx * 2;
      const cInc = cBase + 1;
      const baseColLetter = colIndexToLetter(cBase);
      const incColLetter = colIndexToLetter(cInc);
      incColLetters.push(incColLetter);

      merges.push({ startRow: 2, startCol: cBase, endRow: 2, endCol: cInc });
      cells[`2,${cBase}`] = { raw: `${pt.name} (${pt.unit || 'kWh'})`, style: { bold: true, align: 'center', bgColor: '#eae4d6' } };
      cells[`3,${cBase}`] = { raw: '表底码', style: { bold: true, align: 'center', bgColor: '#f3efe4' } };
      cells[`3,${cInc}`] = { raw: '时段电量', style: { bold: true, align: 'center', bgColor: '#f3efe4', color: '#0369a1' } };

      for (let h = 0; h < 24; h++) {
        const r = 4 + h;
        cells[`${r},${cBase}`] = { raw: `=DD(${pt.id}, "@ROW")`, style: { align: 'center', decimals: 2 } };
        if (h === 0) {
          cells[`${r},${cInc}`] = { raw: '--', style: { align: 'center', color: '#334155' } };
        } else {
          cells[`${r},${cInc}`] = {
            raw: `=IF(${baseColLetter}${r + 1}>=${baseColLetter}${r}, ${baseColLetter}${r + 1}-${baseColLetter}${r}, "--")`,
            style: { align: 'center', bold: true, color: '#0369a1', decimals: 2 }
          };
        }
      }
      cells[`28,${cBase}`] = { raw: `=DD_INC(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#ecfdf5', color: '#047857', decimals: 2 } };
      cells[`28,${cInc}`] = { raw: `=SUM(${incColLetter}5:${incColLetter}28)`, style: { bold: true, align: 'center', bgColor: '#ecfdf5', color: '#047857', decimals: 2 } };
    });

    if (pick.length > 0) {
      const sumCol = 1 + pick.length * 2;
      merges.push({ startRow: 2, startCol: sumCol, endRow: 3, endCol: sumCol });
      cells[`2,${sumCol}`] = { raw: '各点时段电量合计', style: { bold: true, align: 'center', bgColor: '#e0f2fe', color: '#0369a1' } };
      for (let h = 0; h < 24; h++) {
        const r = 4 + h;
        const expr = incColLetters.map(l => `NZ(${l}${r + 1},0)`).join('+');
        cells[`${r},${sumCol}`] = {
          raw: h === 0 ? '--' : `=${expr}`,
          style: { align: 'center', bold: true, decimals: 2, color: '#0c4a6e' }
        };
      }
      const sumColL = colIndexToLetter(sumCol);
      cells[`28,${sumCol}`] = { raw: `=SUM(${sumColL}6:${sumColL}28)`, style: { bold: true, align: 'center', bgColor: '#ecfdf5', color: '#047857', decimals: 2 } };
    }

    for (let h = 0; h < 24; h++) {
      cells[`${4 + h},0`] = { raw: `${pad2(h)}:00`, style: { bold: true, align: 'center', bgColor: '#f8fafc' } };
    }
    cells['28,0'] = { raw: '日累计总量', style: { bold: true, align: 'center', bgColor: '#ecfdf5', color: '#047857' } };

    return {
      id: 'starter_dd_hourly',
      name: '电度分时与电量核算 (样板)',
      rowCount,
      colCount,
      colWidths: [100, ...Array(colCount - 1).fill(132)],
      rowHeights: [42, 26, 30, 28, ...Array(rowCount - 4).fill(28)],
      cells,
      merges,
      defaultTimePace: 3600
    };
  }

  if (key === 'yc-monthly') {
    const pick = ycPts.slice(0, 2);
    const ptCount = Math.max(1, pick.length);
    const colCount = 1 + ptCount * 4;
    const rowCount = 39; // 0:标题, 1:副标题, 2:测点分组头, 3:子列头, 4..34: 01日~31日, 35:月最大值, 36:最大时刻, 37:月最小值, 38:月平均值
    const cells: Record<string, CellData> = {};
    const merges: MergeRange[] = [
      { startRow: 0, startCol: 0, endRow: 0, endCol: colCount - 1 },
      { startRow: 1, startCol: 0, endRow: 1, endCol: colCount - 1 },
      { startRow: 2, startCol: 0, endRow: 3, endCol: 0 }
    ];

    cells['0,0'] = {
      raw: `${stationTitle} 遥测月度运行统计报表`,
      style: { bold: true, fontSize: 16, align: 'center', border: false }
    };
    cells['1,0'] = {
      raw: '="统计月份：" & PERIOD_TEXT() & "（本月共 " & DAYS_IN_MONTH() & " 天）｜ 每日极值、均值与峰谷差统计"',
      style: { fontSize: 11, align: 'center', border: false, color: '#1e293b' }
    };
    cells['2,0'] = { raw: '日期', style: { bold: true, align: 'center', bgColor: '#eae4d6' } };

    for (let d = 1; d <= 31; d++) {
      const r = 3 + d;
      cells[`${r},0`] = {
        raw: `${pad2(d)}日`,
        style: { bold: true, align: 'center', bgColor: '#f8fafc' }
      };
    }
    cells['35,0'] = { raw: '月最大值', style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c' } };
    cells['36,0'] = { raw: '最大时刻', style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#1e293b' } };
    cells['37,0'] = { raw: '月最小值', style: { bold: true, align: 'center', bgColor: '#f0f9ff', color: '#0369a1' } };
    cells['38,0'] = { raw: '月平均值', style: { bold: true, align: 'center', bgColor: '#f1f5f9' } };

    for (let idx = 0; idx < ptCount; idx++) {
      const pt = pick[idx];
      const pid = pt ? pt.id : 62000001;
      const ptTitle = pt ? `${pt.name}${pt.unit ? ` (${pt.unit})` : ''}` : '遥测测点_1';
      const cBase = 1 + idx * 4;
      merges.push({ startRow: 2, startCol: cBase, endRow: 2, endCol: cBase + 3 });
      cells[`2,${cBase}`] = { raw: ptTitle, style: { bold: true, align: 'center', bgColor: '#eae4d6' } };
      cells[`3,${cBase}`] = { raw: '日最大值', style: { bold: true, align: 'center', bgColor: '#f3efe4', color: '#be123c' } };
      cells[`3,${cBase + 1}`] = { raw: '日最小值', style: { bold: true, align: 'center', bgColor: '#f3efe4', color: '#0369a1' } };
      cells[`3,${cBase + 2}`] = { raw: '日平均值', style: { bold: true, align: 'center', bgColor: '#f3efe4' } };
      cells[`3,${cBase + 3}`] = { raw: '日峰谷差', style: { bold: true, align: 'center', bgColor: '#f3efe4', color: '#7c3aed' } };

      const maxColL = colIndexToLetter(cBase);
      const minColL = colIndexToLetter(cBase + 1);
      const avgColL = colIndexToLetter(cBase + 2);
      const diffColL = colIndexToLetter(cBase + 3);

      for (let d = 1; d <= 31; d++) {
        const r = 3 + d;
        cells[`${r},${cBase}`] = { raw: `=MAX_PT(${pid}, "@ROW")`, style: { align: 'center', decimals: 2 } };
        cells[`${r},${cBase + 1}`] = { raw: `=MIN_PT(${pid}, "@ROW")`, style: { align: 'center', decimals: 2 } };
        cells[`${r},${cBase + 2}`] = { raw: `=AVG_PT(${pid}, "@ROW")`, style: { align: 'center', decimals: 2 } };
        cells[`${r},${cBase + 3}`] = { raw: `=${maxColL}${r + 1}-${minColL}${r + 1}`, style: { align: 'center', decimals: 2, color: '#6d28d9' } };
      }

      cells[`35,${cBase}`] = { raw: `=MAX_PT(${pid})`, style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c', decimals: 2 } };
      cells[`35,${cBase + 1}`] = { raw: `=MAX(${minColL}5:${minColL}35)`, style: { bold: true, align: 'center', bgColor: '#fffbeb', decimals: 2 } };
      cells[`35,${cBase + 2}`] = { raw: `=MAX(${avgColL}5:${avgColL}35)`, style: { bold: true, align: 'center', bgColor: '#fffbeb', decimals: 2 } };
      cells[`35,${cBase + 3}`] = { raw: `=MAX(${diffColL}5:${diffColL}35)`, style: { bold: true, align: 'center', bgColor: '#fffbeb', decimals: 2 } };

      cells[`36,${cBase}`] = { raw: `=MAX_TIME(${pid})`, style: { align: 'center', bgColor: '#fffbeb', color: '#1e293b' } };
      cells[`36,${cBase + 1}`] = { raw: '--', style: { align: 'center', bgColor: '#fffbeb', color: '#334155' } };
      cells[`36,${cBase + 2}`] = { raw: '--', style: { align: 'center', bgColor: '#fffbeb', color: '#334155' } };
      cells[`36,${cBase + 3}`] = { raw: '--', style: { align: 'center', bgColor: '#fffbeb', color: '#334155' } };

      cells[`37,${cBase}`] = { raw: `=MIN(${maxColL}5:${maxColL}35)`, style: { bold: true, align: 'center', bgColor: '#f0f9ff', decimals: 2 } };
      cells[`37,${cBase + 1}`] = { raw: `=MIN_PT(${pid})`, style: { bold: true, align: 'center', bgColor: '#f0f9ff', color: '#0369a1', decimals: 2 } };
      cells[`37,${cBase + 2}`] = { raw: `=MIN(${avgColL}5:${avgColL}35)`, style: { bold: true, align: 'center', bgColor: '#f0f9ff', decimals: 2 } };
      cells[`37,${cBase + 3}`] = { raw: `=MIN(${diffColL}5:${diffColL}35)`, style: { bold: true, align: 'center', bgColor: '#f0f9ff', decimals: 2 } };

      cells[`38,${cBase}`] = { raw: `=AVERAGE(${maxColL}5:${maxColL}35)`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2 } };
      cells[`38,${cBase + 1}`] = { raw: `=AVERAGE(${minColL}5:${minColL}35)`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2 } };
      cells[`38,${cBase + 2}`] = { raw: `=AVG_PT(${pid})`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2 } };
      cells[`38,${cBase + 3}`] = { raw: `=AVERAGE(${diffColL}5:${diffColL}35)`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2 } };
    }

    return {
      id: 'starter_yc_monthly',
      name: '遥测月度运行统计报 (样板)',
      rowCount,
      colCount,
      colWidths: [92, ...Array(colCount - 1).fill(116)],
      rowHeights: [42, 26, 30, 28, ...Array(rowCount - 4).fill(28)],
      cells,
      merges,
      defaultTimePace: 900,
      defaultPeriodMode: 'monthly'
    };
  }

  if (key === 'dd-monthly') {
    const pick = ddPts.slice(0, 2);
    const ptCount = Math.max(1, pick.length);
    const colCount = 1 + ptCount * 3 + (ptCount > 1 ? 1 : 0);
    const rowCount = 38; // 0:标题, 1:副标题, 2:分组头, 3:子列头, 4..34: 01日~31日, 35:月累计, 36:日均电量, 37:单日最高
    const cells: Record<string, CellData> = {};
    const merges: MergeRange[] = [
      { startRow: 0, startCol: 0, endRow: 0, endCol: colCount - 1 },
      { startRow: 1, startCol: 0, endRow: 1, endCol: colCount - 1 },
      { startRow: 2, startCol: 0, endRow: 3, endCol: 0 }
    ];

    cells['0,0'] = {
      raw: `${stationTitle} 月度电度底码与电量汇总报表`,
      style: { bold: true, fontSize: 16, align: 'center', border: false }
    };
    cells['1,0'] = {
      raw: '="统计月份：" & PERIOD_TEXT() & "（共 " & DAYS_IN_MONTH() & " 天）｜ 每日表底码起止值与日/月累计电量核算"',
      style: { fontSize: 11, align: 'center', border: false, color: '#1e293b' }
    };
    cells['2,0'] = { raw: '日期', style: { bold: true, align: 'center', bgColor: '#eae4d6' } };

    for (let d = 1; d <= 31; d++) {
      cells[`${3 + d},0`] = {
        raw: `${pad2(d)}日`,
        style: { bold: true, align: 'center', bgColor: '#f8fafc' }
      };
    }
    cells['35,0'] = { raw: '月累计电量', style: { bold: true, align: 'center', bgColor: '#ecfdf5', color: '#047857' } };
    cells['36,0'] = { raw: '日均电量', style: { bold: true, align: 'center', bgColor: '#f1f5f9' } };
    cells['37,0'] = { raw: '单日最高电量', style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c' } };

    const incColLetters: string[] = [];
    for (let idx = 0; idx < ptCount; idx++) {
      const pt = pick[idx];
      const pid = pt ? pt.id : 35000001;
      const ptTitle = pt ? `${pt.name} (${pt.unit || 'kWh'})` : '电度表_1 (kWh)';
      const cBase = 1 + idx * 3;
      const startL = colIndexToLetter(cBase);
      const endL = colIndexToLetter(cBase + 1);
      const incL = colIndexToLetter(cBase + 2);
      incColLetters.push(incL);

      merges.push({ startRow: 2, startCol: cBase, endRow: 2, endCol: cBase + 2 });
      cells[`2,${cBase}`] = { raw: ptTitle, style: { bold: true, align: 'center', bgColor: '#eae4d6' } };
      cells[`3,${cBase}`] = { raw: '日起码', style: { bold: true, align: 'center', bgColor: '#f3efe4' } };
      cells[`3,${cBase + 1}`] = { raw: '日止码', style: { bold: true, align: 'center', bgColor: '#f3efe4' } };
      cells[`3,${cBase + 2}`] = { raw: '日电量', style: { bold: true, align: 'center', bgColor: '#f3efe4', color: '#0369a1' } };

      for (let d = 1; d <= 31; d++) {
        const r = 3 + d;
        cells[`${r},${cBase}`] = { raw: `=DD(${pid}, "@ROW", "START")`, style: { align: 'center', decimals: 2 } };
        cells[`${r},${cBase + 1}`] = { raw: `=DD(${pid}, "@ROW", "END")`, style: { align: 'center', decimals: 2 } };
        cells[`${r},${cBase + 2}`] = {
          raw: `=IF(${endL}${r + 1}>=${startL}${r + 1}, ${endL}${r + 1}-${startL}${r + 1}, "--")`,
          style: { align: 'center', bold: true, color: '#0369a1', decimals: 2 }
        };
      }

      cells[`35,${cBase}`] = { raw: `=DD(${pid}, "MONTH_START")`, style: { align: 'center', bgColor: '#ecfdf5', color: '#1e293b', decimals: 2 } };
      cells[`35,${cBase + 1}`] = { raw: `=DD(${pid}, "MONTH_END")`, style: { align: 'center', bgColor: '#ecfdf5', color: '#1e293b', decimals: 2 } };
      cells[`35,${cBase + 2}`] = { raw: `=SUM(${incL}5:${incL}35)`, style: { bold: true, align: 'center', bgColor: '#ecfdf5', color: '#047857', decimals: 2 } };

      cells[`36,${cBase}`] = { raw: '--', style: { align: 'center', bgColor: '#f1f5f9', color: '#334155' } };
      cells[`36,${cBase + 1}`] = { raw: '--', style: { align: 'center', bgColor: '#f1f5f9', color: '#334155' } };
      cells[`36,${cBase + 2}`] = { raw: `=AVERAGE(${incL}5:${incL}35)`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2 } };

      cells[`37,${cBase}`] = { raw: '--', style: { align: 'center', bgColor: '#fffbeb', color: '#334155' } };
      cells[`37,${cBase + 1}`] = { raw: '--', style: { align: 'center', bgColor: '#fffbeb', color: '#334155' } };
      cells[`37,${cBase + 2}`] = { raw: `=MAX(${incL}5:${incL}35)`, style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c', decimals: 2 } };
    }

    if (ptCount > 1) {
      const sumCol = 1 + ptCount * 3;
      const sumL = colIndexToLetter(sumCol);
      merges.push({ startRow: 2, startCol: sumCol, endRow: 3, endCol: sumCol });
      cells[`2,${sumCol}`] = { raw: '各点日电量合计', style: { bold: true, align: 'center', bgColor: '#e0f2fe', color: '#0369a1' } };
      for (let d = 1; d <= 31; d++) {
        const r = 3 + d;
        const sumExpr = incColLetters.map(l => `NZ(${l}${r + 1},0)`).join('+');
        cells[`${r},${sumCol}`] = {
          raw: `=IF(COUNTA(${incColLetters[0]}${r + 1})>0, ${sumExpr}, "--")`,
          style: { align: 'center', bold: true, color: '#0c4a6e', decimals: 2 }
        };
      }
      cells[`35,${sumCol}`] = { raw: `=SUM(${sumL}5:${sumL}35)`, style: { bold: true, align: 'center', bgColor: '#ecfdf5', color: '#047857', decimals: 2 } };
      cells[`36,${sumCol}`] = { raw: `=AVERAGE(${sumL}5:${sumL}35)`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2 } };
      cells[`37,${sumCol}`] = { raw: `=MAX(${sumL}5:${sumL}35)`, style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c', decimals: 2 } };
    }

    return {
      id: 'starter_dd_monthly',
      name: '电度月度电量汇总表 (样板)',
      rowCount,
      colCount,
      colWidths: [92, ...Array(colCount - 1).fill(124)],
      rowHeights: [42, 26, 30, 28, ...Array(rowCount - 4).fill(28)],
      cells,
      merges,
      defaultTimePace: 900,
      defaultPeriodMode: 'monthly'
    };
  }

  if (key === 'voltage-monthly') {
    const pick = ycPts.slice(0, 10);
    const colCount = 10;
    const rowCount = Math.max(10, 4 + pick.length);
    const cells: Record<string, CellData> = {};
    cells['0,0'] = {
      raw: `${stationTitle} 月度运行考核与合格率统计表`,
      style: { bold: true, fontSize: 16, align: 'center', border: false }
    };
    cells['1,0'] = {
      raw: '="考核月份：" & PERIOD_TEXT() & "（共 " & DAYS_IN_MONTH() & " 天）｜ 全月极值、峰谷差、越限点次与合格率汇总"',
      style: { fontSize: 11, align: 'center', border: false, color: '#1e293b' }
    };

    const headers = ['序号', '设备名称', '测点名称', '单位', '月最大值', '最大发生时间', '月最小值', '月平均值', '越限点次', '月合格率(%)'];
    headers.forEach((h, c) => {
      cells[`2,${c}`] = { raw: h, style: { bold: true, align: 'center', bgColor: '#eae4d6' } };
    });

    pick.forEach((pt, idx) => {
      const r = 3 + idx;
      cells[`${r},0`] = { raw: String(idx + 1), style: { align: 'center', color: '#1e293b' } };
      cells[`${r},1`] = { raw: pt.devName, style: { align: 'center' } };
      cells[`${r},2`] = { raw: pt.name, style: { bold: true, align: 'center' } };
      cells[`${r},3`] = { raw: pt.unit || '-', style: { align: 'center' } };
      cells[`${r},4`] = { raw: `=MAX_PT(${pt.id})`, style: { align: 'center', bold: true, color: '#be123c', decimals: 2 } };
      cells[`${r},5`] = { raw: `=MAX_TIME(${pt.id})`, style: { align: 'center', color: '#1e293b' } };
      cells[`${r},6`] = { raw: `=MIN_PT(${pt.id})`, style: { align: 'center', bold: true, color: '#0369a1', decimals: 2 } };
      cells[`${r},7`] = { raw: `=AVG_PT(${pt.id})`, style: { align: 'center', decimals: 2 } };
      cells[`${r},8`] = { raw: `=OVER_LIMIT_CNT(${pt.id}, 0, 500)`, style: { align: 'center', color: '#b45309', decimals: 0 } };
      cells[`${r},9`] = { raw: `=PASS_RATE(${pt.id}, 0, 500)`, style: { align: 'center', bold: true, color: '#047857', decimals: 2 } };
    });

    return {
      id: 'starter_voltage_monthly',
      name: '运行考核与合格率月报 (样板)',
      rowCount,
      colCount,
      colWidths: [56, 130, 170, 60, 102, 124, 102, 102, 92, 108],
      rowHeights: [42, 26, 32, ...Array(rowCount - 3).fill(28)],
      cells,
      merges: [
        { startRow: 0, startCol: 0, endRow: 0, endCol: 9 },
        { startRow: 1, startCol: 0, endRow: 1, endCol: 9 }
      ],
      defaultTimePace: 900,
      defaultPeriodMode: 'monthly'
    };
  }

  // extreme-summary
  const pick = ycPts.slice(0, 12);
  const colCount = 9;
  const rowCount = Math.max(10, 4 + pick.length);
  const cells: Record<string, CellData> = {};
  cells['0,0'] = { raw: `${stationTitle} 设备运行极值与均值统计表`, style: { bold: true, fontSize: 16, align: 'center', border: false } };
  cells['1,0'] = { raw: '统计周期内设备运行极值、极值时刻及平均值汇总', style: { fontSize: 11, align: 'center', border: false, color: '#1e293b' } };

  const headers = ['序号', '设备名称', '测点名称', '单位', '最大值', '最大时刻', '最小值', '最小时刻', '均值'];
  headers.forEach((h, c) => {
    cells[`2,${c}`] = { raw: h, style: { bold: true, align: 'center', bgColor: '#eae4d6' } };
  });

  pick.forEach((pt, idx) => {
    const r = 3 + idx;
    cells[`${r},0`] = { raw: String(idx + 1), style: { align: 'center', color: '#1e293b' } };
    cells[`${r},1`] = { raw: pt.devName, style: { align: 'center' } };
    cells[`${r},2`] = { raw: pt.name, style: { bold: true, align: 'center' } };
    cells[`${r},3`] = { raw: pt.unit || '-', style: { align: 'center' } };
    cells[`${r},4`] = { raw: `=MAX_PT(${pt.id})`, style: { align: 'center', bold: true, color: '#be123c', decimals: 2 } };
    cells[`${r},5`] = { raw: `=MAX_TIME(${pt.id})`, style: { align: 'center', color: '#1e293b' } };
    cells[`${r},6`] = { raw: `=MIN_PT(${pt.id})`, style: { align: 'center', bold: true, color: '#0369a1', decimals: 2 } };
    cells[`${r},7`] = { raw: `=MIN_TIME(${pt.id})`, style: { align: 'center', color: '#1e293b' } };
    cells[`${r},8`] = { raw: `=AVG_PT(${pt.id})`, style: { align: 'center', decimals: 2 } };
  });

  return {
    id: 'starter_extreme_summary',
    name: '设备运行极值综合表 (样板)',
    rowCount,
    colCount,
    colWidths: [60, 145, 200, 68, 112, 105, 112, 105, 112],
    rowHeights: [42, 26, 32, ...Array(rowCount - 3).fill(28)],
    cells,
    merges: [
      { startRow: 0, startCol: 0, endRow: 0, endCol: 8 },
      { startRow: 1, startCol: 0, endRow: 1, endCol: 8 }
    ],
    defaultTimePace: 900
  };
}

// ============================================================================
// 7. 合并单元格辅助与 Excel XML (.xls) / CSV 导出
// ============================================================================
export function findMergeCovering(merges: MergeRange[], r: number, c: number): MergeRange | null {
  for (const m of merges) {
    if (r >= m.startRow && r <= m.endRow && c >= m.startCol && c <= m.endCol) {
      return m;
    }
  }
  return null;
}

export function exportReportToExcelXml(
  doc: ReportTemplateDoc,
  evalCells: Record<string, EvaluatedCell>,
  fileName: string
) {
  const escXml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const colsXml = doc.colWidths
    .map(w => `<Column ss:AutoFitWidth="0" ss:Width="${Math.round(w * 0.75)}"/>`)
    .join('');

  const rowsXml: string[] = [];
  for (let r = 0; r < doc.rowCount; r++) {
    const h = Math.round((doc.rowHeights[r] || 26) * 0.75);
    const cellsXml: string[] = [];
    for (let c = 0; c < doc.colCount; c++) {
      const m = findMergeCovering(doc.merges, r, c);
      if (m && (m.startRow !== r || m.startCol !== c)) {
        continue;
      }
      const ev = evalCells[cellKey(r, c)];
      const mergeAcross = m ? m.endCol - m.startCol : 0;
      const mergeDown = m ? m.endRow - m.startRow : 0;
      const mergeAttrs =
        (mergeAcross > 0 ? ` ss:MergeAcross="${mergeAcross}"` : '') +
        (mergeDown > 0 ? ` ss:MergeDown="${mergeDown}"` : '');

      const val = ev?.value;
      const isNum = typeof val === 'number' && !isNaN(val) && isFinite(val) && !ev?.error;
      const typeAttr = isNum ? 'Number' : 'String';
      const content = isNum ? String(val) : escXml(ev?.displayText ?? '');
      const styleId = ev?.style?.bold ? 'sBold' : (ev?.style?.border === false ? 'sPlain' : 'sDefault');

      cellsXml.push(
        `<Cell ss:Index="${c + 1}" ss:StyleID="${styleId}"${mergeAttrs}><Data ss:Type="${typeAttr}">${content}</Data></Cell>`
      );
    }
    rowsXml.push(`<Row ss:Height="${h}">${cellsXml.join('')}</Row>`);
  }

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="sDefault">
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#94A3B8"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#94A3B8"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#94A3B8"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#94A3B8"/>
   </Borders>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
  </Style>
  <Style ss:ID="sBold">
   <Font ss:Bold="1"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#64748B"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#64748B"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#64748B"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#64748B"/>
   </Borders>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
  </Style>
  <Style ss:ID="sPlain">
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
  </Style>
 </Styles>
 <Worksheet ss:Name="PRS7000报表">
  <Table>
   ${colsXml}
   ${rowsXml.join('\n   ')}
  </Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.setAttribute('download', `${fileName}.xls`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function exportReportToCsv(
  doc: ReportTemplateDoc,
  evalCells: Record<string, EvaluatedCell>,
  fileName: string
) {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lines: string[] = [];
  for (let r = 0; r < doc.rowCount; r++) {
    const cols: string[] = [];
    for (let c = 0; c < doc.colCount; c++) {
      const ev = evalCells[cellKey(r, c)];
      cols.push(esc(ev?.displayText ?? ''));
    }
    lines.push(cols.join(','));
  }
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.setAttribute('download', `${fileName}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ============================================================================
// 8. 规范化函数说明字典（与求值引擎 100% 一一对应，绝无未定义虚假函数）
// ============================================================================
export type FunctionDocCategory = 'scada' | 'aggregate' | 'math_logic';

export interface FunctionParamSpec {
  name: string;
  type: string;
  required: boolean;
  defaultVal: string;
  meaning: string;
}

export interface ReportFunctionDoc {
  name: string;
  aliases?: string[];
  category: FunctionDocCategory;
  signature: string;
  summary: string;
  params: FunctionParamSpec[];
  returns: string;
  example: string;
  notes?: string;
}

export const REPORT_FUNCTION_DOCS: ReportFunctionDoc[] = [
  // --- SCADA 历史取数函数 ---
  {
    name: 'YC',
    category: 'scada',
    signature: '=YC(pointId, [timeArg], [atTime])',
    summary: '按表格指定时刻或日期检索遥测测点的历史采样值。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '遥测测点 ID（通常为 62xxxxxx），可从左侧测点树点击填入。' },
      { name: 'timeArg', type: '字符串', required: false, defaultVal: '当前时段末', meaning: '"@ROW"（自动读取同行左侧时刻或月内日号 01日~31日）、"HH:MM"、"YYYY-MM-DD HH:MM"、"START"、"END"、"MONTH_START"、"MONTH_END" 或相对偏移 "-1h"。' },
      { name: 'atTime', type: '字符串', required: false, defaultVal: '"END"', meaning: '当 timeArg 为日期（如月报 "01日"）时，可补充指定当日内时刻，如 "12:00"、"START" 或 "END"。' }
    ],
    returns: '数值；若该时刻无有效采样或为小月不存在日期（如 2 月 30 日）返回空值（显示 --）。',
    example: '=YC(62000001, "@ROW")',
    notes: '系统会根据左侧时刻或公式时间粒度自动对齐取数，并支持前后 120 秒容差匹配。'
  },
  {
    name: 'DD',
    category: 'scada',
    signature: '=DD(pointId, [timeArg], [atTime])',
    summary: '按表格指定时刻或日期检索电度测点的历史表底码示值。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '电度测点 ID（通常为 35xxxxxx）。' },
      { name: 'timeArg', type: '字符串', required: false, defaultVal: '当前时段末', meaning: '"@ROW"、"HH:MM"、"01日"~"31日"、"START"、"END"、"MONTH_START"、"MONTH_END"。' },
      { name: 'atTime', type: '字符串', required: false, defaultVal: '"END"', meaning: '月报按日统计时可选 "START"（当日00:00起码）或 "END"（当日24:00止码）。' }
    ],
    returns: '数值（表底码）；无数据时显示 --。',
    example: '=DD(35000001, "@ROW", "START")',
    notes: '日报配合相邻小时做差，月报配合 =DD(..., "@ROW", "START") 与 "END" 即可精准核算每日及全月电量。'
  },
  {
    name: 'HIST',
    category: 'scada',
    signature: '=HIST(pointId, timeArg, [mode])',
    summary: '通用历史测点采样函数，可显式指定等间隔曲线或原始采样序列模式。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '遥测（62xxxxxx）或电度（35xxxxxx）测点 ID。' },
      { name: 'timeArg', type: '字符串', required: false, defaultVal: '当前时段末', meaning: '时刻参数，写法同 YC / DD。' },
      { name: 'mode', type: '字符串', required: false, defaultVal: '"curve"', meaning: '仅支持 "curve"（等间隔对齐曲线）或 "common"（按实际采样周期返回）。' }
    ],
    returns: '数值；无数据时显示 --。',
    example: '=HIST(62000001, "12:00", "curve")'
  },
  {
    name: 'DD_INC',
    category: 'scada',
    signature: '=DD_INC(pointId, [startTime, endTime])',
    summary: '统计电度测点在指定区间内的净增量（区间末有效底码减去区间首有效底码）。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '电度测点 ID（35xxxxxx）。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前查询起始时间', meaning: '可选起始时间，如 "00:00" 或 "YYYY-MM-DD"。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间，如 "23:59" 或 "YYYY-MM-DD"。' }
    ],
    returns: '非负增量数值；若有效点不足 2 个或发生倒走则显示 --。',
    example: '=DD_INC(35000001)'
  },
  {
    name: 'MAX_PT',
    category: 'scada',
    signature: '=MAX_PT(pointId, [startTime, endTime])',
    summary: '按极值模式统计测点在指定区间内的真实最大值。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '遥测或电度测点 ID。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前查询起始时间', meaning: '可选自定义起始时间或单一日期 "YYYY-MM-DD"。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选自定义结束时间（与 startTime 成对使用）。' }
    ],
    returns: '区间最大值数值；无数据时显示 --。',
    example: '=MAX_PT(62000001)'
  },
  {
    name: 'MAX_TIME',
    category: 'scada',
    signature: '=MAX_TIME(pointId, [startTime, endTime])',
    summary: '获取测点在统计区间内最大值出现的精确时刻（HH:MM:SS）。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '测点 ID。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前查询起始时间', meaning: '可选起始时间。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间。' }
    ],
    returns: '时刻字符串（如 "14:35:00"）；无数据时显示 --。',
    example: '=MAX_TIME(62000001)'
  },
  {
    name: 'MIN_PT',
    category: 'scada',
    signature: '=MIN_PT(pointId, [startTime, endTime])',
    summary: '按极值模式统计测点在指定区间内的真实最小值。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '测点 ID。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前查询起始时间', meaning: '可选起始时间。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间。' }
    ],
    returns: '区间最小值数值；无数据时显示 --。',
    example: '=MIN_PT(62000001)'
  },
  {
    name: 'MIN_TIME',
    category: 'scada',
    signature: '=MIN_TIME(pointId, [startTime, endTime])',
    summary: '获取测点在统计区间内最小值出现的精确时刻（HH:MM:SS）。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '测点 ID。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前查询起始时间', meaning: '可选起始时间。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间。' }
    ],
    returns: '时刻字符串（如 "04:15:00"）；无数据时显示 --。',
    example: '=MIN_TIME(62000001)'
  },
  {
    name: 'AVG_PT',
    category: 'scada',
    signature: '=AVG_PT(pointId, [startTime, endTime])',
    summary: '基于区间内所有有效历史采样点计算算术平均值（自动剔除缺测空点）。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '测点 ID。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前查询起始时间', meaning: '可选起始时间。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间。' }
    ],
    returns: '算术平均值；无有效样本时显示 --。',
    example: '=AVG_PT(62000001)'
  },
  {
    name: 'COUNT_PT',
    category: 'scada',
    signature: '=COUNT_PT(pointId, [startTime, endTime])',
    summary: '统计区间内有效（非空）历史采样点数。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '测点 ID。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前查询起始时间', meaning: '可选起始时间。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间。' }
    ],
    returns: '整数样本个数。',
    example: '=COUNT_PT(62000001)'
  },
  {
    name: 'PASS_RATE',
    category: 'scada',
    signature: '=PASS_RATE(pointId, lowLimit, highLimit, [startTime, endTime])',
    summary: '按给定的上下限阈值统计测点在区间内处于合格范围 [lowLimit, highLimit] 的百分比（%）。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '遥测测点 ID（如母线电压）。' },
      { name: 'lowLimit', type: '数字/单元格', required: true, defaultVal: '-', meaning: '合格下限阈值（含边界），例如 9.8 或 $B$3。' },
      { name: 'highLimit', type: '数字/单元格', required: true, defaultVal: '-', meaning: '合格上限阈值（含边界），例如 10.7 或 $C$3。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前报表时段', meaning: '可选 "@ROW"（月报统计当日合格率）或单日 "YYYY-MM-DD"。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间（与 startTime 成对使用）。' }
    ],
    returns: '0~100 之间的百分比数值。',
    example: '=PASS_RATE(62000001, 9.8, 10.7)'
  },
  {
    name: 'OVER_LIMIT_CNT',
    category: 'scada',
    signature: '=OVER_LIMIT_CNT(pointId, lowLimit, highLimit, [startTime, endTime])',
    summary: '统计测点在统计周期内低于下限或高于上限的越限采样点次数，常用于月度电压/温度越限考核。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '遥测测点 ID。' },
      { name: 'lowLimit', type: '数字/单元格', required: true, defaultVal: '-', meaning: '正常下限阈值。' },
      { name: 'highLimit', type: '数字/单元格', required: true, defaultVal: '-', meaning: '正常上限阈值。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前报表时段', meaning: '可选 "@ROW" 或起始时间。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间。' }
    ],
    returns: '非负整数越限点数。',
    example: '=OVER_LIMIT_CNT(62000001, 9.8, 10.7)'
  },
  {
    name: 'LOAD_RATE',
    category: 'scada',
    signature: '=LOAD_RATE(pointId, ratedCapacity, [startTime, endTime])',
    summary: '计算设备平均负载率（%），等于统计区间平均值除以额定容量（或额定电流）乘以 100。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '主变功率、线路电流等遥测测点 ID。' },
      { name: 'ratedCapacity', type: '数字/单元格', required: true, defaultVal: '-', meaning: '设备额定容量/额定电流基准值（必须大于 0）。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前报表时段', meaning: '可选 "@ROW"（月报求每日负载率）或起始时间。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间。' }
    ],
    returns: '负载率百分比数值（%）。',
    example: '=LOAD_RATE(62000001, 500, "@ROW")'
  },
  {
    name: 'PEAK_VALLEY_DIFF',
    category: 'scada',
    signature: '=PEAK_VALLEY_DIFF(pointId, [startTime, endTime])',
    summary: '统计测点在指定区间内的峰谷差（真实最大值减去真实最小值），常用于负荷月报波动分析。',
    params: [
      { name: 'pointId', type: '整数', required: true, defaultVal: '-', meaning: '遥测测点 ID。' },
      { name: 'startTime', type: '字符串', required: false, defaultVal: '当前报表时段', meaning: '可选 "@ROW"（求每日峰谷差）或起始时间。' },
      { name: 'endTime', type: '字符串', required: false, defaultVal: '当前查询结束时间', meaning: '可选结束时间。' }
    ],
    returns: '非负峰谷差数值；无数据时显示 --。',
    example: '=PEAK_VALLEY_DIFF(62000001, "@ROW")'
  },

  // --- 表格聚合与统计函数 ---
  {
    name: 'SUM',
    category: 'aggregate',
    signature: '=SUM(arg1, [arg2, ...])',
    summary: '对单个数值、单元格或矩形区域内的数值进行求和（自动跳过空值与文本）。',
    params: [
      { name: 'arg1, arg2...', type: '数字/单元格/区域', required: true, defaultVal: '-', meaning: '如 B4:B27 或 B4, C4, D4。' }
    ],
    returns: '求和数值。',
    example: '=SUM(B4:B27)'
  },
  {
    name: 'AVERAGE',
    aliases: ['AVG'],
    category: 'aggregate',
    signature: '=AVERAGE(arg1, [arg2, ...])',
    summary: '对指定单元格或区域内的有效数值求算术平均值（支持别名 AVG）。',
    params: [
      { name: 'arg1, arg2...', type: '数字/单元格/区域', required: true, defaultVal: '-', meaning: '如 B4:B27 或多个单元格。' }
    ],
    returns: '平均值；若区域内无任何数值则返回空（--）。',
    example: '=AVERAGE(B4:B27)'
  },
  {
    name: 'MAX',
    category: 'aggregate',
    signature: '=MAX(arg1, [arg2, ...])',
    summary: '求单元格、区域或参数列表中的最大数值（自动忽略空单元格）。',
    params: [
      { name: 'arg1, arg2...', type: '数字/单元格/区域', required: true, defaultVal: '-', meaning: '单元格坐标或区域，如 B4:B27。' }
    ],
    returns: '最大值；无有效数字时返回空（--）。',
    example: '=MAX(B4:B27)'
  },
  {
    name: 'MIN',
    category: 'aggregate',
    signature: '=MIN(arg1, [arg2, ...])',
    summary: '求单元格、区域或参数列表中的最小数值（自动忽略空单元格）。',
    params: [
      { name: 'arg1, arg2...', type: '数字/单元格/区域', required: true, defaultVal: '-', meaning: '单元格坐标或区域，如 B4:B27。' }
    ],
    returns: '最小值；无有效数字时返回空（--）。',
    example: '=MIN(B4:B27)'
  },
  {
    name: 'COUNT',
    category: 'aggregate',
    signature: '=COUNT(arg1, [arg2, ...])',
    summary: '统计参数或区域中属于数字类型的有效单元格个数。',
    params: [
      { name: 'arg1, arg2...', type: '单元格/区域', required: true, defaultVal: '-', meaning: '如 B4:B27。' }
    ],
    returns: '整数个数。',
    example: '=COUNT(B4:B27)'
  },
  {
    name: 'COUNTA',
    category: 'aggregate',
    signature: '=COUNTA(arg1, [arg2, ...])',
    summary: '统计参数或区域中非空单元格的个数（包含数字和文本）。',
    params: [
      { name: 'arg1, arg2...', type: '单元格/区域', required: true, defaultVal: '-', meaning: '如 B4:B27。' }
    ],
    returns: '整数个数。',
    example: '=COUNTA(B4:B27)'
  },

  // --- 数学与逻辑函数 ---
  {
    name: 'ROUND',
    category: 'math_logic',
    signature: '=ROUND(number, [digits])',
    summary: '将数值四舍五入到指定的小数位数。',
    params: [
      { name: 'number', type: '数字/表达式', required: true, defaultVal: '-', meaning: '待修约数值或单元格引用。' },
      { name: 'digits', type: '整数', required: false, defaultVal: '2', meaning: '保留小数位数（0~8）。' }
    ],
    returns: '修约后的数值。',
    example: '=ROUND(B4*1.05, 2)'
  },
  {
    name: 'ABS',
    category: 'math_logic',
    signature: '=ABS(number)',
    summary: '计算数值的绝对值。',
    params: [
      { name: 'number', type: '数字/表达式', required: true, defaultVal: '-', meaning: '输入数值或单元格引用。' }
    ],
    returns: '非负数值。',
    example: '=ABS(B4-C4)'
  },
  {
    name: 'FLOOR',
    category: 'math_logic',
    signature: '=FLOOR(number)',
    summary: '向下取整（不大于当前数值的最大整数）。',
    params: [{ name: 'number', type: '数字/表达式', required: true, defaultVal: '-', meaning: '输入数值。' }],
    returns: '整数。',
    example: '=FLOOR(B4)'
  },
  {
    name: 'CEIL',
    category: 'math_logic',
    signature: '=CEIL(number)',
    summary: '向上取整（不小于当前数值的最小整数）。',
    params: [{ name: 'number', type: '数字/表达式', required: true, defaultVal: '-', meaning: '输入数值。' }],
    returns: '整数。',
    example: '=CEIL(B4)'
  },
  {
    name: 'SQRT',
    category: 'math_logic',
    signature: '=SQRT(number)',
    summary: '计算非负数的平方根。',
    params: [{ name: 'number', type: '数字/表达式', required: true, defaultVal: '-', meaning: '非负数值（负数返回 #NUM!）。' }],
    returns: '平方根数值。',
    example: '=SQRT(B4^2 + C4^2)'
  },
  {
    name: 'POW',
    category: 'math_logic',
    signature: '=POW(base, exponent)',
    summary: '计算幂次方（等效于运算符 base ^ exponent）。',
    params: [
      { name: 'base', type: '数字', required: true, defaultVal: '-', meaning: '底数。' },
      { name: 'exponent', type: '数字', required: true, defaultVal: '-', meaning: '指数。' }
    ],
    returns: '幂运算结果。',
    example: '=POW(B4, 2)'
  },
  {
    name: 'MOD',
    category: 'math_logic',
    signature: '=MOD(dividend, divisor)',
    summary: '求两数相除的余数。',
    params: [
      { name: 'dividend', type: '数字', required: true, defaultVal: '-', meaning: '被除数。' },
      { name: 'divisor', type: '数字', required: true, defaultVal: '-', meaning: '除数（为 0 时返回 #DIV/0!）。' }
    ],
    returns: '余数。',
    example: '=MOD(B4, 10)'
  },
  {
    name: 'IF',
    category: 'math_logic',
    signature: '=IF(condition, trueValue, [falseValue])',
    summary: '根据条件判断真假，分别返回不同结果。',
    params: [
      { name: 'condition', type: '逻辑表达式', required: true, defaultVal: '-', meaning: '条件式，如 B5>=B4、AND(...)、OR(...)。' },
      { name: 'trueValue', type: '任意', required: true, defaultVal: '-', meaning: '条件为真时的返回值。' },
      { name: 'falseValue', type: '任意', required: false, defaultVal: '""', meaning: '条件为假时的返回值。' }
    ],
    returns: '对应分支的值。',
    example: '=IF(B5>=B4, B5-B4, "--")'
  },
  {
    name: 'AND',
    category: 'math_logic',
    signature: '=AND(cond1, cond2, ...)',
    summary: '多个条件全部成立时返回 TRUE，否则返回 FALSE。',
    params: [{ name: 'cond1, cond2...', type: '逻辑表达式', required: true, defaultVal: '-', meaning: '两个或多个逻辑条件。' }],
    returns: '布尔值 TRUE / FALSE。',
    example: '=IF(AND(B4>=9.8, B4<=10.7), "合格", "越限")'
  },
  {
    name: 'OR',
    category: 'math_logic',
    signature: '=OR(cond1, cond2, ...)',
    summary: '多个条件中任意一个成立即返回 TRUE。',
    params: [{ name: 'cond1, cond2...', type: '逻辑表达式', required: true, defaultVal: '-', meaning: '两个或多个逻辑条件。' }],
    returns: '布尔值 TRUE / FALSE。',
    example: '=IF(OR(B4>10.7, B4<9.8), "越限", "正常")'
  },
  {
    name: 'IFERROR',
    category: 'math_logic',
    signature: '=IFERROR(expr, fallback)',
    summary: '若表达式产生错误（如 #DIV/0!）或结果为空值（--），则返回指定的备用值。',
    params: [
      { name: 'expr', type: '表达式', required: true, defaultVal: '-', meaning: '需要监测的主表达式。' },
      { name: 'fallback', type: '任意', required: true, defaultVal: '-', meaning: '出错或为空时替代显示的值。' }
    ],
    returns: '主值或备用值。',
    example: '=IFERROR(B4/C4, 0)'
  },
  {
    name: 'NZ',
    category: 'math_logic',
    signature: '=NZ(expr, [defaultVal])',
    summary: '空值转默认值函数。常用于将缺测格转为 0 参与多列加减，避免空值穿透导致整行变空。',
    params: [
      { name: 'expr', type: '表达式/单元格', required: true, defaultVal: '-', meaning: '要检查的表达式或单元格。' },
      { name: 'defaultVal', type: '任意', required: false, defaultVal: '0', meaning: '为空时的替代默认值。' }
    ],
    returns: '原值或默认值。',
    example: '=NZ(C5,0)+NZ(E5,0)'
  },
  {
    name: 'DAYS_IN_MONTH',
    category: 'math_logic',
    signature: '=DAYS_IN_MONTH([dateStr])',
    summary: '返回当前统计月份（或指定日期所在月）的实际自然天数（28 / 29 / 30 / 31）。',
    params: [
      { name: 'dateStr', type: '字符串', required: false, defaultVal: '当前查询基准月', meaning: '可选日期或年月字符串，如 "2026-02"。' }
    ],
    returns: '整数天数（28~31），常用于月报日均值、可用小时数计算或动态标题拼接。',
    example: '=DAYS_IN_MONTH()'
  },
  {
    name: 'PERIOD_TEXT',
    category: 'math_logic',
    signature: '=PERIOD_TEXT()',
    summary: '返回当前顶部选择的统计周期文本（如日报 "2026-11-19" 或月报 "2026-11"），常用于动态报表副标题。',
    params: [],
    returns: '当前统计周期字符串。',
    example: '="统计月份：" & PERIOD_TEXT()'
  }
];

export const SUPPORTED_FUNCTION_NAMES: Set<string> = new Set(
  REPORT_FUNCTION_DOCS.flatMap(d => [d.name, ...(d.aliases || [])])
);

export const REPORT_SYNTAX_RULES: Array<{ title: string; syntax: string; desc: string }> = [
  {
    title: '单元格相对与绝对引用',
    syntax: 'B4  /  $B$4  /  B4:B27',
    desc: '所有公式必须以英文等号 "=" 开头。字母代表列（A~Z），数字代表行（1起）。使用 $ 可锁定行列，在向下/向右拖拽填充时保持引用不变；冒号 ":" 表示矩形连续区域。'
  },
  {
    title: '算术、逻辑与文本拼接运算符',
    syntax: '+  -  *  /  ^  &  =  <>  >  <  >=  <=',
    desc: '支持括号嵌套改变优先级。"^" 为幂运算；"&" 用于文本拼接；"<>" 与 "!=" 均表示不等于。'
  },
  {
    title: '"@ROW" 同行自动时刻/日期识别',
    syntax: '=YC(62000001, "@ROW")  /  =MAX_PT(62000001, "@ROW")',
    desc: '日报中左列填写 "00:00"~"23:00" 时取整点；月报中左列填写 "01日"~"31日"（或 "11-01"）时自动拼接所选月份按天统计（如大小月不存在的 31 日会自动显示 "--"）。'
  },
  {
    title: '缺测空值传播保护机制',
    syntax: '无数据时显示 "--" ，聚合自动跳过空值',
    desc: '无历史记录、缺测或小月不存在日期返回 null（显示 --）。二元算术遇到 null 保持 null；SUM/AVERAGE/MAX/MIN 自动跳过 null（含小月空白行）；多列相加需按 0 处理时请用 =NZ(A1, 0)。'
  }
];

/**
 * 校验报表模板中所有公式是否仅使用了规范化的已定义函数（禁止存在未定义虚假函数）
 */
export function validateDocumentFunctions(doc: ReportTemplateDoc): Array<{ coord: string; raw: string; error: string }> {
  const issues: Array<{ coord: string; raw: string; error: string }> = [];
  const checkAst = (node: AstNode, coord: string, raw: string) => {
    if (node.kind === 'call') {
      if (!SUPPORTED_FUNCTION_NAMES.has(node.name)) {
        issues.push({ coord, raw, error: `使用了未定义函数 ${node.name}()` });
      }
      node.args.forEach(a => checkAst(a, coord, raw));
    } else if (node.kind === 'binary') {
      checkAst(node.left, coord, raw);
      checkAst(node.right, coord, raw);
    } else if (node.kind === 'unary') {
      checkAst(node.arg, coord, raw);
    }
  };

  for (const [k, cell] of Object.entries(doc.cells || {})) {
    const raw = (cell?.raw ?? '').trim();
    if (!raw.startsWith('=')) continue;
    const [rStr, cStr] = k.split(',');
    const coord = cellCoordToLabel(Number(rStr), Number(cStr));
    try {
      const ast = parseExpression(raw.slice(1));
      checkAst(ast, coord, raw);
    } catch (err: any) {
      issues.push({ coord, raw, error: err?.message || '公式语法错误' });
    }
  }
  return issues;
}
