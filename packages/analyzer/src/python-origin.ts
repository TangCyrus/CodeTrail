// Inspect the captured AST in isolation, preserving absolute UTF-16 offsets used by snapshot evidence.
export const PYTHON_ORIGIN = String.raw`
import ast, json, re, sys
def unit(raw):
    bom = int(raw.startswith("\ufeff"))
    text = raw[bom:]
    lines = re.split(r"\r\n|\r|\n",text)
    starts = [bom]
    for i,m in enumerate(re.finditer(r"\r\n|\r|\n",text)):
        starts.append(starts[-1]+len(lines[i].encode("utf-16-le"))//2+len(m.group()))
    def at(n):
        prefix=lines[n.lineno-1].encode()[:n.col_offset].decode()
        return starts[n.lineno-1]+len(prefix.encode("utf-16-le"))//2
    def expr(n,depth=0):
        label=lines[n.lineno-1].encode()[n.col_offset:n.end_col_offset if n.lineno==n.end_lineno else None].decode()[:100]
        e=dict(at=at(n),line=n.lineno,label=label,kind="unknown")
        if depth>=5: return e
        if isinstance(n,ast.Constant): e["kind"]="literal"
        if isinstance(n,ast.Name): e.update(kind="name",label=n.id)
        if isinstance(n,ast.BinOp): e.update(kind="operation",args=[expr(n.left,depth+1),expr(n.right,depth+1)])
        if isinstance(n,ast.Call):
            args=n.args+[k.value for k in n.keywords]
            e.update(kind="call",at=at(n.func), args=[expr(a,depth+1) for a in args[:10]],
                keywords=[None]*len(n.args[:10])+[k.arg for k in n.keywords[:10]],
                unpacked=len(args)>10 or any(isinstance(a,ast.Starred) for a in n.args) or any(k.arg is None for k in n.keywords))
        return e
    scopes=[]; calls=[]
    def collect(body,position,params,simple):
        scope=dict(at=position,params=params,simple=simple,writes=[],returns=[],barriers=[],uncertainNames=[])
        scopes.append(scope)
        def walk(n,conditional=False):
            if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)):
                scope["uncertainNames"].append(n.name)
                for capture in ast.walk(n):
                    if isinstance(capture,(ast.Nonlocal,ast.Global)):
                        scope["uncertainNames"].extend(capture.names)
                if isinstance(n,ast.ClassDef):
                    for child in n.body:
                        if isinstance(child,(ast.FunctionDef,ast.AsyncFunctionDef)): walk(child)
                    return
                a=n.args
                names=None if a.vararg or a.kwarg else [p.arg for p in a.posonlyargs+a.args+a.kwonlyargs]
                collect(n.body,at(n),names,isinstance(n,ast.FunctionDef) and not n.decorator_list)
                return
            if isinstance(n,ast.Lambda): return
            if isinstance(n,ast.Call):
                calls.append(dict(owner=position,expr=expr(n)))
                if isinstance(n.func,ast.Name) and n.func.id in ("exec","eval"): scope["barriers"].append(at(n))
            if isinstance(n,(ast.Import,ast.ImportFrom)):
                for alias in n.names:
                    if alias.name=="*": scope["barriers"].append(at(n))
                    else: scope["uncertainNames"].append(alias.asname or alias.name.split(".")[0])
            lhs=None; rhs=None
            if isinstance(n,ast.Assign) and len(n.targets)==1: lhs=n.targets[0];rhs=n.value
            if isinstance(n,ast.AnnAssign): lhs=n.target;rhs=n.value
            if lhs is not None and rhs is not None:
                if isinstance(lhs,ast.Name): name=lhs.id
                elif isinstance(lhs,ast.Attribute) and isinstance(lhs.value,ast.Name): name=lhs.value.id+"."+lhs.attr
                else: name=""
                if name: scope["writes"].append(dict(at=at(n),line=n.lineno,name=name,value=expr(rhs),conditional=conditional))
                else: scope["barriers"].append(at(n))
            elif isinstance(n,ast.Return) and n.value:
                scope["returns"].append(dict(at=at(n),line=n.lineno,name="返回值",value=expr(n.value),conditional=conditional))
            elif isinstance(n,ast.stmt) and not isinstance(n,(ast.Expr,ast.Pass,ast.Import,ast.ImportFrom)):
                scope["barriers"].append(at(n)); conditional=True
            if isinstance(n,(ast.NamedExpr,ast.ListComp,ast.DictComp,ast.SetComp,ast.GeneratorExp)):
                scope["barriers"].append(at(n)); return
            for child in ast.iter_child_nodes(n): walk(child,conditional)
        for n in body: walk(n)
    collect(ast.parse(text).body,-1,[],True)
    return dict(scopes=scopes,calls=calls)
def parse(source):
    try: return unit(source)
    except (SyntaxError,ValueError,RecursionError): return None
print(json.dumps([parse(s) for s in json.load(sys.stdin)]))
`;
