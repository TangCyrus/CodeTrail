import ts from "typescript";
import type { OriginExpr, OriginScope, OriginUnit } from "./origin-ir.js";

export function tsOriginUnit(path: string, source: string): OriginUnit {
  const file = ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);
  const unit: OriginUnit = { scopes: [], calls: [] };
  const pos = (n: ts.Node) => n.getStart(file);
  const line = (n: ts.Node) => file.getLineAndCharacterOfPosition(pos(n)).line+1;
  function expr(n: ts.Expression, depth=0): OriginExpr {
    const e: OriginExpr = {at:pos(n),line:line(n),label:source.slice(pos(n),Math.min(n.end,pos(n)+100)),kind:"unknown"};
    if (depth>=5) return e;
    if (ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isNonNullExpression(n)) return expr(n.expression,depth+1);
    if (ts.isIdentifier(n)) e.kind="name";
    else if (ts.isLiteralExpression(n)||[ts.SyntaxKind.NullKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.TrueKeyword].includes(n.kind)) e.kind="literal";
    else if (ts.isBinaryExpression(n) && [ts.SyntaxKind.PlusToken,ts.SyntaxKind.MinusToken,ts.SyntaxKind.AsteriskToken,ts.SyntaxKind.SlashToken].includes(n.operatorToken.kind)) {
      e.kind="operation"; e.args=[expr(n.left,depth+1),expr(n.right,depth+1)];
    } else if (ts.isCallExpression(n)||ts.isNewExpression(n)) {
      const args=n.arguments ?? [];
      e.kind="call"; e.at=pos(n.expression); e.args=args.slice(0,10).map(a=>expr(a,depth+1));
      e.unpacked=args.length>10 || args.some(ts.isSpreadElement) || ts.isCallExpression(n) && !!n.questionDotToken;
    }
    return e;
  }
  function scope(at:number,params:string[]|null,simple:boolean): OriginScope {
    const s:OriginScope={at,params,simple,writes:[],returns:[],barriers:[],uncertainNames:[]};unit.scopes.push(s);return s;
  }
  function visit(n:ts.Node,s:OriginScope,conditional:boolean) {
    if (ts.isFunctionDeclaration(n)||ts.isFunctionExpression(n)||ts.isArrowFunction(n)||ts.isMethodDeclaration(n)) {
      if (!n.body) return;
      const parent=ts.isVariableDeclaration(n.parent) && n.parent.initializer===n ? n.parent : n;
      const params=n.parameters.every(p=>ts.isIdentifier(p.name)&&!p.dotDotDotToken&&p.name.text!=="this") ? n.parameters.map(p=>p.name.getText(file)) : null;
      const local=scope(pos(parent),params,!n.asteriskToken&&!n.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword||ts.isDecorator(m)));
      if (ts.isBlock(n.body)) n.body.statements.forEach(c=>visit(c,local,false));
      else {local.returns.push({at:pos(n),line:line(n),name:"返回值",value:expr(n.body),conditional:false});visit(n.body,local,false);}
      // A nested function can rebind an outer name between two reads.
      const captured = new Set(local.uncertainNames);
      for (const write of local.writes) captured.add(write.name);
      for (const name of captured) if (!s.uncertainNames.includes(name)) s.uncertainNames.push(name);
      return;
    }
    if(ts.isFunctionLike(n)) return;
    if(ts.isStatement(n) && !ts.isVariableStatement(n) && !ts.isReturnStatement(n) && !ts.isExpressionStatement(n)
      && !ts.isImportDeclaration(n) && !ts.isExportDeclaration(n) && !ts.isClassDeclaration(n) && !ts.isInterfaceDeclaration(n) && !ts.isTypeAliasDeclaration(n)){
      s.barriers.push(pos(n)); conditional=true;
    }
    if(ts.isCallExpression(n)||ts.isNewExpression(n)) {
      unit.calls.push({owner:s.at,expr:expr(n)});
      if(ts.isIdentifier(n.expression)&&n.expression.text==="eval") s.barriers.push(pos(n));
    }
    if(ts.isVariableDeclaration(n)&&n.initializer){
      if(ts.isIdentifier(n.name)) s.writes.push({at:pos(n),line:line(n),name:n.name.text,value:expr(n.initializer),conditional});
      else s.barriers.push(pos(n));
    }
    if(ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment){
      if(ts.isExpressionStatement(n.parent)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken)
        s.writes.push({at:pos(n.parent),line:line(n),name:n.left.getText(file),value:expr(n.right),conditional});
      else { s.barriers.push(pos(n)); if(ts.isIdentifier(n.left)) s.uncertainNames.push(n.left.text); }
    }
    if(ts.isPostfixUnaryExpression(n)||ts.isPrefixUnaryExpression(n)&&(n.operator===ts.SyntaxKind.PlusPlusToken||n.operator===ts.SyntaxKind.MinusMinusToken)) {
      s.barriers.push(pos(n)); if(ts.isIdentifier(n.operand)) s.uncertainNames.push(n.operand.text);
    }
    if(ts.isReturnStatement(n)&&n.expression) s.returns.push({at:pos(n),line:line(n),name:"返回值",value:expr(n.expression),conditional});
    ts.forEachChild(n,c=>visit(c,s,conditional));
  }
  visit(file,scope(-1,[],true),false);
  return unit;
}
