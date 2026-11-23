# Python 支持

CodeTrail 0.12.0 可分析 Python 和 TS/JS 混合项目。安装 Node.js 24.x，并在运行 CodeTrail 的环境中准备 Python 3.10+。浏览器工作台和 MCP 都会自动识别 `.py`。

```powershell
npm run build
npm run analyze -- examples/python-order
npm run open -- examples/python-order
```

也可把示例路径替换为自己的项目目录。安装多个 Python 版本时，可在启动工作台或 MCP 的环境中设置 `CODETRAIL_PYTHON`，值为项目外的解释器绝对路径。默认查找 PATH 中的 Python。新装解释器或修改环境变量后，重启进程并刷新分析。

支持函数、异步函数、类、方法、模块变量、类属性、本地绝对与相对导入、导入别名，以及可定位的词法调用和引用。可以查询 `main → submit → total`、打开每条边的源码位置，或把 `submit` 设为阅读起点。Git 比较可识别 `.py` 变化、追踪同侧静态调用及相关测试位置。测试位置根据 `tests/`、`test_*.py`、`*_test.py` 等路径识别，仍需实际运行测试确认覆盖和结果。

解析器在隔离模式下调用本机 Python 的标准库 `ast`，读取扫描器已捕获的文本。仓库模块、测试、构建配置及依赖均无需运行或安装。源码位置转换为 CodeTrail 使用的 UTF-16 偏移，证据保留原文行尾、内容和文件哈希。[Python AST](https://docs.python.org/3/library/ast.html) · [Python 隔离模式](https://docs.python.org/3/using/cmdline.html#cmdoption-I)

Python 导入按选定根目录和 `src/` 布局在已捕获文件内查找，遇到冲突时保留歧义。实例和继承分发、装饰器替换的定义、运行时可调用对象、动态导入、重导出、自定义搜索路径和跨语言边不做推断。标准库和内置名称属于外部引用，其他无法定位的依赖保留缺口。首版只支持 UTF-8 `.py`，不解析 `.pyi` 或 Notebook。

单次 Python 解析最多读取 8 MiB 源码，有 12 秒子进程期限与 AST 节点数、关系提取预算。语法错误、解释器不可用或超限会在分析概览报告。文件依然可以查看，Git 仍能比较文本。只分析 TS/JS 的项目无需安装 Python。
