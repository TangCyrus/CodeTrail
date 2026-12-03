import type { SourceFileRecord, SymbolRecord } from "@codetrail/shared";

const identifier = String.raw`[$_\p{ID_Start}][$\p{ID_Continue}]*`;
const nameToken = new RegExp(`^${identifier}$`, "u");
const reserved = new Set(["await", "yield", "return", "lambda", "function", "class", "async", "new", "if", "else", "for", "in", "and", "or", "not", "throw"]);
const numbers = /^\d+(?:\.\d+)?$/;
const parameters = String.raw`\([\w\p{ID_Continue}\s.,$:=?<>|&\[\]]*\)`;
const typeName = String.raw`[$_\p{ID_Start}][$\p{ID_Continue}.<>,|& \t\[\]]*`;
const tsResult = String.raw`(?:\s*:\s*${typeName})?`;
const pythonHead = new RegExp(String.raw`^def[ \t]+${identifier}[ \t]*${parameters}[ \t]*(?:->[ \t]*${typeName})?[ \t]*:[ \t]*(?:\r\n|\r|\n)?[ \t]*return(?![$\p{ID_Continue}])[ \t]*`, "u");
const jsHead = new RegExp(String.raw`^(?:(?:export|default|static|public|private|protected|override)\s+)*(?:function(?:\s+${identifier})?|${identifier})\s*${parameters}${tsResult}\s*(?=\{)`, "u");
const arrowHead = new RegExp(String.raw`^(?:${identifier}\s*=\s*)?(?:${parameters}${tsResult}|${identifier})\s*=>\s*`, "u");
const blockReturn = /^\{\s*return(?![$\p{ID_Continue}])[ \t]*/u;

// Whitelist names, members, numeric literals, calls and basic arithmetic. This
// recognizer only establishes the shape of an expression, never name resolution.
function simpleExpression(expression: string): boolean {
  const tokens = expression.match(/[$_\p{ID_Start}][$\p{ID_Continue}]*|\d+(?:\.\d+)?|[^ \t]/gu) ?? [];
  if (!tokens.length || tokens.length > 96) return false;
  let index = 0;
  function readName(): boolean {
    const token = tokens[index];
    if (!token || !nameToken.test(token) || reserved.has(token)) return false;
    index++;
    return true;
  }
  function value(): boolean {
    if (tokens[index] === "(") {
      index++;
      if (!arithmetic() || tokens[index++] !== ")") return false;
    } else if (numbers.test(tokens[index] ?? "")) index++;
    else if (!readName()) return false;
    while (tokens[index] === "." || tokens[index] === "(") {
      if (tokens[index++] === ".") {
        if (!readName()) return false;
      } else {
        if (tokens[index] !== ")") {
          if (!arithmetic()) return false;
          while (tokens[index] === ",") {
            index++;
            if (!arithmetic()) return false;
          }
        }
        if (tokens[index++] !== ")") return false;
      }
    }
    return true;
  }
  function arithmetic(): boolean {
    if (!value()) return false;
    while (["+", "-", "*", "/"].includes(tokens[index] ?? "")) {
      index++;
      if (!value()) return false;
    }
    return true;
  }
  return arithmetic() && index === tokens.length;
}

/** Return the unmodified single-line expression and its UTF-16 file offset. */
export function readSimpleReturn(source: string, symbol: SymbolRecord, language: SourceFileRecord["language"]): { expression: string; startOffset: number } | null {
  if (symbol.kind !== "function" && symbol.kind !== "method") return null;
  const { startOffset, endOffset } = symbol.range;
  if (startOffset < 0 || endOffset > source.length || endOffset <= startOffset || endOffset - startOffset > 4096) return null;
  const declaration = source.slice(startOffset, endOffset);
  const python = language === "py";
  const header = python ? pythonHead.exec(declaration) : jsHead.exec(declaration) ?? arrowHead.exec(declaration);
  if (!header) return null;
  let offset = header[0].length;
  let tail = declaration.slice(offset);
  if (!python && tail.startsWith("{")) {
    const statement = blockReturn.exec(tail);
    if (!statement || !tail.endsWith("}")) return null;
    offset += statement[0].length;
    tail = tail.slice(statement[0].length, -1).trimEnd().replace(/;$/, "");
  }
  const expression = tail.trimEnd();
  if (!expression || expression.length > 480 || /[\r\n\u2028\u2029]/.test(expression) || !simpleExpression(expression)) return null;
  return { expression, startOffset: startOffset + offset };
}
