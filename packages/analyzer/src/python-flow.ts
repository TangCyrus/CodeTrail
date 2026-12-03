// Reads one captured file as text. No imports from the inspected project.
export const PYTHON_FLOW = String.raw`
import ast, json, re, sys
data = json.load(sys.stdin)
text = data["text"].removeprefix("\ufeff")
lines = re.split(r"\r\n|\r|\n", text)
tree = ast.parse(text)
def snippet(n):
    b = lines[n.lineno-1].encode()
    end = n.end_col_offset if n.lineno == n.end_lineno else len(b)
    label = b[n.col_offset:end].decode()[:80]
    return label + ("…" if n.lineno != n.end_lineno or end-n.col_offset > 80 else "")
def value(n, budget, depth=0):
    budget[0] -= 1
    obj = dict(role="value", label=snippet(n), line=n.lineno, inputs=[])
    if depth >= 4 or budget[0] <= 0:
        obj["label"] += "（表达式折叠）"
        return obj
    children = []
    if isinstance(n, ast.Call):
        obj.update(role="call", label=snippet(n.func)+"(…)")
        obj["line"] = n.func.lineno
        prefix = lines[n.func.lineno-1].encode()[:n.func.col_offset].decode()
        obj["calleeColumn"] = 1 + len(prefix.encode("utf-16-le"))//2 + int(n.func.lineno == 1 and data["text"].startswith("\ufeff"))
        children = [(f"实参 {i+1}", arg) for i,arg in enumerate(n.args)]
        children += [(kw.arg or "**",kw.value) for kw in n.keywords]
    elif isinstance(n, ast.BinOp):
        obj.update(role="operation", label=snippet(n))
        children = [("左操作数", n.left), ("右操作数", n.right)]
    for via, child in children[:6]:
        if budget[0] <= 0: break
        obj["inputs"].append(dict(via=via, value=value(child, budget, depth+1)))
    if len(obj["inputs"]) < len(children): obj["label"] += "（部分输入）"
    return obj
items = []
stack = [(tree, "模块")]
while stack:
    n, scope = stack.pop()
    if isinstance(n, (ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)): scope = n.name
    stack.extend((child,scope) for child in ast.iter_child_nodes(n))
    if isinstance(n, ast.Assign): items.append((n, " = ".join(snippet(t) for t in n.targets), n.value, "赋值"))
    elif isinstance(n,ast.AnnAssign) and n.value: items.append((n,snippet(n.target),n.value,"赋值"))
    elif isinstance(n,ast.Return) and n.value: items.append((n,scope+" 返回值",n.value,"返回"))
    elif isinstance(n,ast.Expr) and isinstance(n.value,ast.Call): items.append((n,None,n.value,None))
items.sort(key=lambda x: (x[0].lineno,x[0].col_offset))
rows = []
for n,target,expr,via in items[data["offset"]:data["offset"]+12]:
    child = value(expr,[32])
    rows.append(dict(role="sink",label=target[:160],line=n.lineno,inputs=[dict(via=via,value=child)]) if target is not None else child)
print(json.dumps(dict(total=len(items),statements=rows)))
`;
