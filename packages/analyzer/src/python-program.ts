// Bundled with the analyzer. Only captured UTF-8 source text is passed on stdin.
export const PYTHON_PROGRAM = String.raw`
import ast
import builtins
import json
import sys

if sys.version_info < (3, 10):
    print(json.dumps({"unsupported": True}))
    sys.exit()

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
SCOPES = FUNCTIONS + (ast.ClassDef,)
OPAQUE = (ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
BUILTINS = set(dir(builtins))
STDLIB = sys.stdlib_module_names
MAX_RECORDS = 40000
records = 0


class BudgetExceeded(Exception):
    pass


def append(items, value):
    global records
    records += 1
    if records > MAX_RECORDS:
        raise BudgetExceeded()
    items.append(value)


def location(node):
    return [node.lineno, node.col_offset, node.end_lineno, node.end_col_offset]


def point(node):
    return (node.lineno, node.col_offset)


class Scope:
    def __init__(self, owner, kind, parent):
        self.owner = owner
        self.kind = kind
        self.parent = parent
        self.bindings = {}
        self.star = False

    def bind(self, name, node, value=None):
        self.bindings.setdefault(name, []).append((point(node), value))


class Unit:
    def __init__(self, number, path, source):
        self.number = number
        self.path = path
        self.module = Scope(None, "module", None)
        self.scopes = {}
        self.symbols = []
        self.links = []
        self.imports = []
        self.escaping = []
        self.error = None
        try:
            self.tree = ast.parse(source.removeprefix("\ufeff"), filename="<captured-source>")
        except (SyntaxError, ValueError) as error:
            self.error = {"message": str(getattr(error, "msg", "Invalid Python syntax"))[:300],
                          "line": getattr(error, "lineno", None) or 1}
            self.tree = None

    def declare(self, node, name, kind, scope, signature):
        index = len(self.symbols)
        parent = self.symbols[scope.owner] if scope.owner is not None else None
        qualified = parent["qualified"] + "." + name if parent else name
        append(self.symbols, {"name": name, "qualified": qualified, "kind": kind,
                             "parent": scope.owner, "range": location(node),
                             "signature": signature[:400],
                             "exported": scope.kind == "module" and not name.startswith("_")})
        return ("symbol", self.number, index)

    def collect(self, body, scope):
        for node in body:
            self.collect_node(node, scope, True)

    def collect_node(self, node, scope, direct=False):
        if isinstance(node, SCOPES):
            if isinstance(node, ast.ClassDef):
                kind = "class"
                signature = "class " + node.name + "(" + ", ".join(map(ast.unparse, node.bases)) + ")"
            else:
                kind = "method" if scope.kind == "class" else "function"
                keyword = "async def " if isinstance(node, ast.AsyncFunctionDef) else "def "
                signature = keyword + node.name + "(" + ast.unparse(node.args) + ")"
                if node.returns:
                    signature += " -> " + ast.unparse(node.returns)
            ref = self.declare(node, node.name, kind, scope, signature)
            scope.bind(node.name, node, ref if direct and not node.decorator_list else None)
            parent = scope if scope.kind != "class" else scope.parent
            child = Scope(ref[2], "class" if kind == "class" else "function", parent)
            self.scopes[node] = child
            if isinstance(node, FUNCTIONS):
                args = node.args
                for arg in [*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg]:
                    if arg:
                        child.bind(arg.arg, arg)
            for header in self.header(node):
                self.collect_node(header, scope)
            self.collect(node.body, child)
            return
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                if alias.name == "*":
                    scope.star = True
                else:
                    name = alias.asname or alias.name.split(".")[0]
                    scope.bind(name, node, ("import", node, alias) if direct else None)
            self.imports.append((node, scope))
            return
        if isinstance(node, (ast.Assign, ast.AnnAssign)) and scope.kind in ("module", "class"):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            if len(targets) == 1 and isinstance(targets[0], ast.Name):
                target = targets[0]
                kind = "property" if scope.kind == "class" else "variable"
                ref = self.declare(node, target.id, kind, scope, target.id)
                scope.bind(target.id, node, ref if direct and node.value is not None else None)
                for child in ast.iter_child_nodes(node):
                    if child is not target:
                        self.collect_node(child, scope)
                return
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            scope.bind(node.id, node)
        if isinstance(node, ast.Attribute) and isinstance(node.ctx, (ast.Store, ast.Del)):
            receiver = node.value
            while isinstance(receiver, ast.Attribute):
                receiver = receiver.value
            if isinstance(receiver, ast.Name):
                self.escaping.append((scope, receiver.id, node))
        if isinstance(node, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar, ast.MatchMapping)):
            name = getattr(node, "name", None) or getattr(node, "rest", None)
            if name:
                scope.bind(name, node)
        if isinstance(node, (ast.Global, ast.Nonlocal)):
            for name in node.names:
                self.escaping.append((scope, name, node))
        if isinstance(node, ast.Lambda):
            return
        for child in ast.iter_child_nodes(node):
            self.collect_node(child, scope)

    def header(self, node):
        for field, value in ast.iter_fields(node):
            if field == "body":
                continue
            if isinstance(value, ast.AST):
                yield value
            elif isinstance(value, list):
                yield from (child for child in value if isinstance(child, ast.AST))

    def link(self, kind, scope, node, target=None, reason="unresolved"):
        append(self.links, {"kind": kind, "owner": scope.owner, "range": location(node),
                            "target": target, "reason": reason})


def dotted(parts):
    return ".".join(parts) if all(part.isidentifier() for part in parts) else ""


class Resolver:
    def __init__(self, units):
        self.units = units
        self.modules = {}
        roots = {unit.path for unit in units if unit.path in ("__init__.py", "src/__init__.py")}
        for unit in units:
            parts = unit.path.split("/")
            stem = parts[-1][:-3]
            package = stem == "__init__"
            parts = parts[:-1] if package else [*parts[:-1], stem]
            # Support the selected root and conventional src/ layout. Collisions stay ambiguous.
            names = [dotted(parts), dotted(parts[1:]) if parts[:1] == ["src"] else ""]
            # A selected package root can have relative imports even when its parent is out of scope.
            if "__init__.py" in roots and all(part.isidentifier() for part in parts):
                names.append("@root" + ("." + dotted(parts) if parts else ""))
            if "src/__init__.py" in roots and parts[:1] == ["src"] and all(part.isidentifier() for part in parts[1:]):
                names.append("@src" + ("." + dotted(parts[1:]) if len(parts) > 1 else ""))
            unit.names = [name for name in dict.fromkeys(names) if name]
            unit.packages = [name if package else name.rpartition(".")[0] for name in unit.names]
            for name in unit.names:
                self.modules.setdefault(name, []).append(unit.number)

    def module(self, name):
        matches = self.modules.get(name, [])
        if len(matches) == 1:
            return ("file", matches[0]), ""
        return None, "ambiguous" if matches else "external" if name.split(".")[0] in STDLIB else "unresolved"

    def member(self, name, member):
        file, reason = self.module(name)
        if reason == "ambiguous":
            return None, reason
        child, child_reason = self.module(name + "." + member if name else member)
        if file:
            unit = self.units[file[1]]
            if unit.tree is None or unit.module.star:
                return None, "dynamic"
            bindings = unit.module.bindings.get(member, [])
            if bindings:
                if len(bindings) != 1 or child or child_reason == "ambiguous":
                    return None, "ambiguous"
                value = bindings[0][1]
                # Do not follow re-exports or infer instance properties.
                return (value, "") if value and value[0] == "symbol" else (None, "dynamic")
        if child or child_reason == "ambiguous":
            return child, child_reason
        return None, reason or "unresolved"

    def import_target(self, unit, node, alias):
        if isinstance(node, ast.Import):
            return self.module(alias.name)
        if not node.level:
            return self.member(node.module or "", alias.name)
        matches = []
        for package in unit.packages:
            parts = package.split(".") if package else []
            if len(parts) < node.level:
                continue
            prefix = ".".join(parts[:len(parts) - node.level + 1])
            name = ".".join(filter(None, (prefix, node.module)))
            matches.append(self.member(name, alias.name))
        targets = {target for target, _ in matches if target}
        if len(targets) > 1 or any(reason == "ambiguous" for _, reason in matches):
            return None, "ambiguous"
        if len(targets) == 1 and not any(reason == "dynamic" for _, reason in matches):
            return next(iter(targets)), ""
        return None, "dynamic" if any(reason == "dynamic" for _, reason in matches) else "unresolved"

    def binding(self, scope, name, node):
        current = scope
        while current:
            if current.star:
                return None, "dynamic"
            if name in current.bindings:
                bindings = current.bindings[name]
                if len(bindings) != 1:
                    return None, "ambiguous"
                at, value = bindings[0]
                if value is None or (current is scope and at >= point(node)):
                    return None, "dynamic"
                return value, ""
            current = current.parent
        return None, "external" if name in BUILTINS else "unresolved"

    def expression(self, unit, scope, expr):
        parts = []
        root = expr
        while isinstance(root, ast.Attribute):
            parts.insert(0, root.attr)
            root = root.value
        if not isinstance(root, ast.Name):
            return None, "dynamic"
        binding, reason = self.binding(scope, root.id, root)
        if not binding:
            return None, reason
        if binding[0] != "import":
            return (None, "dynamic") if parts else (binding, "")
        node, alias = binding[1:]
        if isinstance(node, ast.Import):
            prefix = alias.name.split(".")
            if not alias.asname:
                required = prefix[1:]
                if parts[:len(required)] != required:
                    return None, "dynamic"
                parts = parts[len(required):]
            if len(parts) == 1:
                return self.member(alias.name, parts[0])
            return (None, "dynamic") if parts else self.module(alias.name)
        target, reason = self.import_target(unit, node, alias)
        if parts and target and target[0] == "file" and len(parts) == 1:
            names = self.units[target[1]].names
            resolutions = [self.member(name, parts[0]) for name in names]
            matches = {value for value, _ in resolutions if value}
            if len(matches) > 1 or any(reason == "ambiguous" for _, reason in resolutions):
                return None, "ambiguous"
            if any(reason == "dynamic" for _, reason in resolutions):
                return None, "dynamic"
            return (next(iter(matches)), "") if matches else (None, "unresolved")
        return (None, "dynamic") if parts and target else (target, reason)

    def read(self, unit, scope, node, suppress_reference=False, opaque=False):
        if isinstance(node, SCOPES):
            for header in unit.header(node):
                self.read(unit, scope, header, opaque=opaque)
            for child in node.body:
                self.read(unit, unit.scopes[node], child, opaque=opaque)
            return
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            return
        opaque = opaque or isinstance(node, OPAQUE)
        if isinstance(node, ast.Call):
            target, reason = (None, "dynamic") if opaque else self.expression(unit, scope, node.func)
            if target and (target[0] != "symbol" or self.units[target[1]].symbols[target[2]]["kind"] not in ("function", "method", "class")):
                target, reason = None, "dynamic"
            unit.link("CALLS", scope, node.func, target, reason)
            # The callee is represented by the call; arguments may contain further calls/references.
            self.read(unit, scope, node.func, True, opaque)
            for child in [*node.args, *node.keywords]:
                self.read(unit, scope, child, opaque=opaque)
            return
        if not opaque and not suppress_reference and isinstance(node, (ast.Name, ast.Attribute)) and isinstance(node.ctx, ast.Load):
            target, _ = self.expression(unit, scope, node)
            if target:
                unit.link("REFERENCES", scope, node, target)
        for child in ast.iter_child_nodes(node):
            self.read(unit, scope, child, suppress_reference or isinstance(node, ast.Attribute), opaque)

    def extract(self, unit):
        if unit.tree is None:
            return
        for node, scope in unit.imports:
            for alias in node.names:
                target, reason = (None, "dynamic") if alias.name == "*" else self.import_target(unit, node, alias)
                if not target and isinstance(node, ast.ImportFrom) and not node.level and node.module:
                    target, _ = self.module(node.module)
                # An import links its module even when the imported member is not statically linked.
                if target and target[0] == "symbol":
                    target = ("file", target[1])
                unit.link("IMPORTS", scope, alias if len(node.names) > 1 else node, target, reason)
        for node in unit.tree.body:
            self.read(unit, unit.module, node)


try:
    units = []
    node_count = 0
    for i, file in enumerate(json.load(sys.stdin)):
        unit = Unit(i, file[0], file[1])
        if unit.tree is not None:
            node_count += sum(1 for _ in ast.walk(unit.tree))
            if node_count > 200000:
                raise BudgetExceeded()
        units.append(unit)
    for unit in units:
        if unit.tree is not None:
            unit.collect(unit.tree.body, unit.module)
            for scope, name, node in unit.escaping:
                while scope:
                    scope.bind(name, node)
                    scope = scope.parent
    resolver = Resolver(units)
    for unit in units:
        resolver.extract(unit)
    print(json.dumps({"version": sys.version.split()[0], "units": [
        {"error": unit.error, "symbols": unit.symbols, "links": unit.links} for unit in units
    ]}, ensure_ascii=True, separators=(",", ":")))
except (BudgetExceeded, RecursionError, MemoryError):
    print(json.dumps({"budget": True}))
`;
