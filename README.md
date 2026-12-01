# CodeTrail

CodeTrail helps coding agents explain a project's architecture, trace relationships between symbols, and assess the potential impact of a change. Each relationship points back to source code so developers can check the agent's reasoning.

The CLI command is `codetrail`, and internal packages use the `@codetrail/*` namespace. When upgrading from an older release, migrate the command, MCP server name, skills, environment variables, and ignore file together. See the [0.3.0 migration guide](docs/命名迁移说明.md).

**Version 0.15.0 is a local preview for coding agents.** It supports TypeScript, JavaScript, Python, and mixed-language projects through six MCP tools and two skills. Codex is the first host tested. The browser workbench runs on its own or shares a snapshot with MCP. Testing with real users and evaluating models' independent tool use and explanation quality are still pending.

Start with the [agent setup guide](docs/Agent接入说明.md), the [standalone workbench installation guide](docs/MVP安装说明.md), or the [known limitations](docs/已知限制.md). The prebuilt Windows ZIP includes the MCP server, skills, and production dependencies. It requires Node.js 24.x. Git comparisons also require Git, and Python analysis requires Python 3.10 or later.

## Release highlights

- **0.15.0:** The workbench opens on a project map with the module directory, suggested reading entry points, and relationship graph side by side. Refreshing requests the graph again even when the snapshot is reused. If a graph request times out, you can retry it or open module files independently.
- **0.14.1:** The architecture view suggests where to start reading. Select a node to highlight its neighbors, then use the toolbar to open the module, expand its relationships, or read its source. The narrow Codex panel retains the project name, and phones support a vertical graph layout.
- **0.14.0:** `$codetrail-understand` adds beginner walkthroughs and troubleshooting. Module cards group source entry points by directory, explain relationships, and suggest core modules to read first. Paste an error, Python traceback, or JavaScript stack trace to find matching source locations or see candidates with the same name. Source analysis diagnostics appear separately; identifying a runtime cause still requires reproduction and verification.
- **0.13.0:** `mcp --workspace` uses the working directory supplied by the host when Codex calls a tool. After switching projects, send a message in the new project to start analysis. Snapshots and Git comparisons are isolated by project. You can also configure a fixed project directory.
- **0.12.0:** Python files participate in architecture overviews, search, graphs, reading recommendations, source evidence, and Git HEAD comparisons. CodeTrail recognizes functions, classes, methods, local imports, and calls it can resolve statically. Python and TS/JS can share a snapshot; cross-language calls remain unresolved. See the [Python guide](docs/Python使用说明.md).
- **0.11.0:** Default reading recommendations defer examples and balance MCP or service integration points, startup code, and cross-module package interfaces. For a specific task, search for symbols and pass one to three `focusNodeIds` to `recommend_reading`. The route follows up to two hops of resolved calls or component relationships; it does not add unrelated code to fill ten steps. The workbench uses the same default ranking. Task-specific starting points are available through MCP. See the [reading recommendation validation](docs/任务阅读推荐验证记录.md) for the rules and same-snapshot comparisons.
- **0.10.0:** Git HEAD analysis reuses local declarations and JSON only when package identity and the old and new lockfiles match and content hashes can be verified. Historical project source still comes from Git; current source comes from the working tree. This restored two-hop cross-package paths and reduced HEAD-side diagnostics to zero for CodeTrail itself. Unverifiable dependencies in TanStack Store remain unresolved. See the [HEAD dependency validation](docs/HEAD依赖环境验证记录.md) for provenance, rejection rules, and measurement details.
- **0.9.0:** Search the changed files saved in a comparison for a symbol, then trace it independently through the selected version's full static graph rather than filtering a truncated overview. The overview shares its budget across starting points in turn and distinguishes path, depth, starting-point, work, and pagination limits. Focused tracing is available in MCP, the browser, and the impact skill. See the [focused path validation](docs/路径聚焦验证记录.md).
- **0.8.0:** CodeTrail can trace `this` in methods on closed objects, aliases of inline nested objects, and native `bind`, `call`, and `apply` when supported by source evidence. Unknown receivers, writes, escapes, and extracted methods remain unresolved, with reasons. Analysis of the original TanStack Store source found two additional calls inside function bodies; unresolved sites remained at 2,035 and external references at 6,471. A separate controlled example verified the nested `this` chain and does not count as a reduction in unresolved sites in the original source. See the [validation of `this` and nested aliases](docs/this与嵌套别名验证记录.md) for the method, performance fix, and limits.
- **0.7.0:** Object-property and interface-method calls can be resolved when their targets are evident in source. CodeTrail follows `const` aliases and newly created factory objects, but does not infer targets from reassigned members, unknown escapes, or type signatures alone. Both MCP and the workbench expose reasons and evidence for unresolved sites. On the same TanStack Store source, this resolved 40 more calls: unresolved sites fell from 2,075 to 2,035, with external references unchanged at 6,471. See the [object dispatch validation](docs/对象分发验证记录.md) and the earlier [0.6.0 factory destructuring results](docs/核心调用与外部引用验证记录.md).

## Connect a coding agent

Build from source as described below, or start in the root of the prebuilt package. Generate the Codex setup bundle:

```powershell
node scripts/setup-codex.mjs --workspace --out "D:\CodeTrail-setup"
```

Follow the [setup guide](docs/Agent接入说明.md) to merge the generated Codex configuration and install both skills. Use `$codetrail-understand` to explore a project or `$codetrail-impact` to inspect a change. The bundle enables the workbench by default: when `$codetrail-understand` starts a walkthrough, Codex opens the current project's graph using the same snapshot as the chat. Add `--no-workbench` when generating the bundle if you only need the MCP tools.

Leave `cwd` unset in the MCP configuration to follow the current workspace. To analyze a fixed directory instead, replace `--workspace` in the command with that directory. Reload Codex after installation or upgrade.

The CodeTrail MCP server does not call a model. Source excerpts returned by its tools enter the host's context; the host configuration determines where those excerpts are sent.

## Run the workbench locally

You need Node.js 24.x and npm 11 or later. Install Git locally if you want to compare changes. The verified environment is Windows 11 with Node.js 24.20.0, npm 11.19.0, and Git 2.55.0.windows.5.

From the repository root:

```powershell
npm ci --ignore-scripts
npm run build
npm run open -- fixtures/reference-lab
```

To explore an example or create a fresh Git alias demo:

```powershell
npm run open -- examples/react-checkout
npm run open -- examples/ts-inventory
npm run open -- examples/python-order
npm run demo:git
```

The Git demo creates a new repository under `artifacts/demo-projects` and prints the directory to open. The original `examples/git-alias` directory remains an uninitialized baseline template. You do not need to run the examples' application code.

To analyze your own project, substitute its directory. Quote paths that contain spaces:

```powershell
npm run open -- "D:\My Projects\My App"
```

By default, the service listens on `127.0.0.1:4317` and opens a browser. Use the **full session link** printed in the terminal. Its fragment contains a credential that the frontend removes from the address bar after reading it. Refreshing the same browser tab preserves the session. Press Ctrl+C to stop the service.

Common launch options:

```powershell
npm run open -- fixtures/reference-lab --port 4400 --no-browser
npm run open -- fixtures/reference-lab --port 0 --data-dir artifacts/local-cache --no-browser
```

`--port 0` picks an available port. `--no-browser` prints the link without opening it. `--data-dir` sets the base directory for CodeTrail's cache. On Windows, the default is `%LOCALAPPDATA%/CodeTrail/cache`. The cache is isolated by project path and keeps the three most recent snapshots with distinct content. **Snapshots contain the full source of analyzed files.** The browser can analyze only the directory selected by the CLI; the API cannot switch to an arbitrary path.

### Navigate the workbench

- Select a module or file to see its details. Double-click a graph node or use the sidebar to go one level deeper.
- Use the breadcrumbs and back button to change scope. Press Ctrl+K (Cmd+K on macOS) to focus global search, then use the arrow keys and Enter to select a result.
- The graph and list offer equivalent navigation. You can show or hide type references, general references, and callback candidates independently.
- Select an edge or its evidence to see the code location, then jump to the highlighted source.
- The workbench periodically checks for changed inputs. If analysis becomes stale, the previous graph and source remain available. Refresh the analysis to generate a new snapshot. You can cancel an analysis or keep reading the previous result while it runs.
- On phones, the list opens by default, with the directory and source each expanding into a single pane. You can switch to the read-only graph to pan and zoom.
- Open the reading guide to find candidate entry points, feature paths, and shared utilities. Expand the reason for a recommendation to inspect the structural evidence. Select a symbol to read it in the sidebar or expand it in the graph.
- The recommended order suggests up to ten reading steps along resolved calls and component relationships. It is not a runtime execution trace. Supplementary entries are labeled.
- Add items to your reading list from a recommendation or the source sidebar, then mark them as read in your list. Progress is stored locally across refreshes and restarts.
- Select a node and open its explanation to ask what the code does, why it matters structurally, or what lies upstream and downstream. Choose guided or compact explanations. Local facts are always available.

## Configure optional AI explanations

Set the server-side environment variables in the PowerShell session where you launch the workbench:

```powershell
$env:OPENAI_API_KEY = "<your API key>"
$env:CODETRAIL_OPENAI_MODEL = "<model ID that supports Responses API structured outputs>"
npm run open -- fixtures/reference-lab
```

Choose a model available to your account that supports JSON Schema structured outputs through the Responses API. CodeTrail requires an explicit model ID rather than defaulting to a model that might be unavailable or retired. `CODETRAIL_OPENAI_API_KEY` takes precedence over `OPENAI_API_KEY`. CodeTrail reads process environment variables and does not load `.env` automatically.

In a node's explanation view, enable on-demand AI for the project, review the file list and expanded source excerpts, then choose the action to send those excerpts for explanation. AI starts **off** each time the service starts. Configuring or enabling it, searching, and reading do not trigger model requests. Only the local service reads the key; the browser neither collects nor stores it.

The default endpoint is `https://api.openai.com/v1/responses`. The request includes the selected node's relative path, signature, local facts, and selected evidence excerpts from the current snapshot. Truncation is visible in the preview. Context is limited to 18,000 characters and 12 evidence excerpts. The character count measures the context JSON, not tokens, and excludes the fixed system instructions. The default output limit is 3,200 tokens, the timeout is 30 seconds, and at most two requests can run concurrently.

Each AI explanation must cite valid evidence IDs from the context actually sent. Valid citations do not prove an explanation is correct; the workbench labels AI explanations, inferences, and local facts separately. Local explanations remain available if citations fail validation, output is incomplete, or a request fails, times out, or is canceled. Canceling also aborts the upstream request, but the provider may still bill for usage already incurred.

AI results are cached in local SQLite storage by snapshot, context, question, reading density, model, endpoint, and prompt version. An identical context can reuse a result. Marking a result as incorrect removes its cache entry. You can also clear the project's entire explanation cache. The cache contains source excerpts and model output.

Set `CODETRAIL_OPENAI_REASONING_EFFORT` to `minimal`, `low`, `medium`, or `high` only if your model supports that value. `CODETRAIL_OPENAI_BASE_URL` overrides the service endpoint. HTTPS is required except for loopback HTTP in controlled local tests. See the [OpenAI Structured Outputs guide](https://developers.openai.com/api/docs/guides/structured-outputs) for the API format.

## Assess the impact of Git changes

Open an existing Git repository or one of its subdirectories:

```powershell
npm run open -- "D:\My Projects\My Git Repo"
```

Open the change impact view and start a comparison. CodeTrail compares **the current HEAD commit with the actual contents of the working tree**, including staged and unstaged changes. Untracked source files within scope are labeled separately. Selecting a subdirectory limits the comparison to that directory. CodeTrail does not initialize Git, commit, switch branches, or install dependencies in the target project.

- The change list shows additions, modifications, deletions, possible renames, and changes in analysis scope. Expand an entry to inspect changed line ranges, changes to signatures, exports, or implementations, and the old and new declarations.
- Relationship paths trace calls, component use, symbol references, and file imports separately in each version. The defaults are two hops and 100 paths in total; the view indicates truncation. Each step preserves the original reference direction and links to source evidence.
- Deleted or disconnected relationships use the old version; new relationships use the new version. CodeTrail never stitches a call chain across versions. Wide screens open the first changed file in the sidebar. On phones, open the old or new source or follow evidence from a path.
- Enable type-only dependencies separately to trace their impact. A file-level import is a conservative association: it does not prove that the importer uses the specific symbol that changed.
- Related tests must have a static relationship path. CodeTrail identifies test files by paths and names such as `tests/`, `__tests__/`, `.test`, and `.spec`. It does not run them or infer coverage or passing results.

Within paired files, CodeTrail matches symbols only when the full name and kind identify them uniquely. A change in line number or node ID alone does not count as an addition or deletion. Renamed or ambiguous symbols are not forced into a match. File rename hints come from Git index similarity or a unique exact-content match. An unstaged move with edits may appear as a deletion and an addition. Line-ending-only changes do not count as code changes; stored source and positions still refer to each version's original text.

A separate worker generates comparisons. You can cancel and retry without losing the previous result. The workbench checks the working tree and HEAD every eight seconds. If either changes, the previous result and both versions of the source remain available until you compare again. SQLite retains the last three comparisons per project, including the full source in scope for both versions, separately from ordinary analysis snapshots.

If Git is unavailable, the directory is not a repository, or the repository has no commits, the workbench explains why there is no baseline. It can still list current source files, but cannot show full historical impact. The analysis limits and unresolved items view reports partial parsing, ignore-rule changes, size limits, and configuration differences. A potential relationship does not prove a failure, and an omitted path does not prove that code is unaffected.

CodeTrail reads HEAD using read-only Git object commands and writes historical files to its own temporary directory for parsing. It does not check out the target project or execute Git clean/smudge filters, textconv, external diffs, or fsmonitor configuration. Rename hints compare only HEAD and index objects; the analyzer always reads the actual working-tree contents. See the [phase four validation report](docs/第四阶段验证记录.md).

## Export JSON

Run the compiled CLI directly for JSON-only standard output. The summary goes to standard error:

```powershell
node apps/local/dist/cli.js analyze fixtures/reference-lab
npm run analyze -- fixtures/reference-lab --out artifacts/reference-lab.json
node apps/local/dist/cli.js --help
```

Options include `--out <file-path>` and `--max-files <positive-integer>`. By default, analysis accepts up to 500 source files of at most 1 MiB each. Exceeding a limit produces a partial result and reasons for skipped files. To change the per-file limit, set `maxFileBytes` in the analyzer API.

The CLI exits with code `0` when it produces a result, even if its status is `partial`. Invocation failures and invalid arguments return `1`. Automation should inspect `status`, `diagnostics`, and `unresolved` as well as the exit code.

## Validation

```powershell
npm run check
npm run test:browser
npm run validate:monorepo
npm run validate:external
npm run benchmark
npm run release
npm run verify:release
```

`npm run check` builds the frontend and backend, runs the Node tests, and checks the manually annotated fixtures. `npm run test:browser` uses a locally installed Chrome to exercise architecture exploration, reading, AI and Git features, layout fallbacks, and source evidence. Python acceptance tests require Python 3.10 or later; set `CODETRAIL_REQUIRE_PYTHON=1` to prevent those tests from being skipped. `npm run validate:monorepo` checks cross-package calls and source evidence in CodeTrail itself. `npm run validate:reading` compares default and task-focused reading routes across two projects and checks old and new impact evidence. It requires the pinned TanStack clone with Git history for `583354f`.

`npm run benchmark` repeatedly measures three examples, synthetic 100- and 500-file projects, and CodeTrail itself in fresh processes. It also measures two-graph Git comparisons. It neither executes target code nor clears the operating system's file cache. Raw samples, hardware details, input snapshots, and performance budget results are saved to `artifacts/phase-five/performance.json`. In a **previous benchmark, before the parser changes**, three initial analyses of a 500-file, 12,977-line project took about 1.97–2.09 seconds on the test machine. Cached search and two-hop queries took about 16 ms at p95, and full Git comparisons took about 19.6–25.2 seconds. These are not guarantees for the current version or other projects of the same size. See the [monorepo validation report](docs/monorepo解析验证记录.md) for 0.4.0 self-analysis timings.

`npm run release` installs production dependencies offline from the lockfile in a separate staging directory, materializes workspace links, and produces a UTF-8 ZIP and a per-file SHA-256 manifest. If the local npm cache is incomplete, use `npm run release -- --online`. `npm run verify:release` extracts the ZIP outside the project into a path containing Chinese characters and spaces. Without installing or building anything, it verifies the CLI, the Windows launcher, Git comparisons, and source navigation in a real browser. The latest package path and checksum are in `artifacts/releases/latest.json`.

Automated AI tests use a mock Responses service on a loopback address and a dummy key. They do not contact OpenAI, even if real model credentials are present. No live model calls or evaluations of explanation quality have been performed.

Browser test configuration lives in `playwright.config.mjs`. Set `CODETRAIL_BROWSER_CHANNEL` to use another installed browser channel, such as `msedge`. The tests do not download a browser.

Validation artifacts are stored under `artifacts/` and are excluded from version control by default:

- `phase-one-validation.json`: True positives, false positives, and false negatives by relationship type, plus fixture diagnostics and analysis timings.
- `reference-lab.json`: Complete relationship snapshot for the normal project fixture.
- `monorepo/`: Cross-package relationships and source evidence from `npm run validate:monorepo` on CodeTrail itself. Frozen source and a previous snapshot can be supplied to compare results on identical inputs. See the [validation report](docs/monorepo解析验证记录.md).
- `external-monorepo/`: Checks of all six MCP tools, pnpm metadata invalidation, controlled changes, and version-specific source evidence on a pinned TanStack Store commit. Prepare a dedicated clone first; see the [external acceptance report](docs/外部monorepo验收记录.md).
- `dependency-entries/`: Same-source comparisons for dependency declarations and unbuilt entry points. See the [validation report](docs/依赖与未构建入口验证记录.md) for preparation commands, version pinning, and remaining limits. MCP does not install target dependencies automatically.
- `degraded-lab.json`: Snapshot showing how analysis handles syntax errors, missing modules, and excluded files.
- `phase-two/`: Desktop, tablet, and phone screenshots. Browser failure diagnostics are stored separately under `browser-test-results/`.
- `phase-three/`: Screenshots of recommendations, reading order, checklists, and AI results and fallbacks at three widths. `design-check/report.json` records design checks for nine page states.
- `phase-four/`: Screenshots of Git changes, paths, type propagation, and historical source. Design checks are in `design-check/`. Git tests initialize and commit examples only in temporary repositories created by the tool.
- `phase-five/`: Acceptance results for representative projects, repeated performance samples, 100-node interactions, and standalone package smoke-test reports and screenshots. Local candidate packages are stored in `releases/` and are also excluded from version control by default.

Fixed fixtures and annotations are in `fixtures/`. `IMPORTS`, `CALLS`, `RENDERS`, and `REGISTERS_CALLBACK` are checked against every annotated occurrence in the fixtures. `REFERENCES` is checked only at eight explicitly annotated sites. These metrics measure agreement with this fixture set, not overall accuracy on real projects. A matched callback candidate does not mean the callback executed.

## Repository layout

```text
apps/
  local/src/cli.ts                  Workbench launch and JSON export commands
  local/src/server.ts               Fastify API, session validation, and static assets
  local/src/analysis-*              Analysis workers and scheduling
  local/src/store.ts                SQLite snapshots, source storage, and retention
  local/src/ai.ts                   Responses API, citation checks, caching, and cancellation
  local/src/explanation-context.ts  Size-limited evidence context with a preview
  local/src/git.ts                  Read-only Git metadata, object access, and scoped history files
  local/src/comparison-*            Comparison workers, jobs, cancellation, and staleness checks
  web/src/                          React workbench, React Flow graph, and source sidebar
packages/
  shared/src/index.ts               Snapshot, file, symbol, relationship, and evidence contracts and integrity checks
  analyzer/src/index.ts             Compiler API adapter and relationship extraction
  analyzer/src/compiler.ts          Scoped reads of configuration, declarations, and compiler context
  analyzer/src/scan.ts              File scanning, ignore rules, size limits, and hashing
  graph/src/index.ts                Reverse dependency traversal with path evidence
  graph/src/explorer.ts             Module aggregation, search, local graphs, and detail views
  graph/src/reading.ts              Recommendations with reasons and bounded reading paths
  graph/src/comparison.ts           Change scope, symbol matching, and version-specific impact paths
fixtures/                           Normal and degraded cases with manual annotations
examples/                           Representative examples, including TSX, TS modules, and Git aliases
tests/                              Analyzer, graph query, CLI, API, and SQLite checks
tests/browser/                      Browser interactions and responsive layout regression tests
scripts/                            Annotation comparisons and validation report generation
docs/                               MVP design and phase reports
```

## What the analyzer resolves

- It recognizes functions, arrow functions, methods, classes, interfaces, types, variables, and parameters, preserving scopes and compiler-generated signature previews.
- It uses TypeScript symbol identity to resolve import aliases, TS `paths`, re-exports, same-name and nested scopes, overload implementations, ordinary methods, and arrow-function fields on classes.
- It records `CONTAINS`, `IMPORTS`, `CALLS`, `REFERENCES`, `RENDERS`, and rule-based `REGISTERS_CALLBACK` candidates separately.
- It distinguishes type-only, value, and mixed imports, as well as type and value references. A class's `extends` clause is a value reference; `implements` is a type reference. This is not an analysis of runtime behavior after bundling.
- Callback parameters, `any`, ambiguous unions, and targets that cannot be resolved remain in `unresolved`, with reasons and available candidates.
- Every relationship includes evidence: a file hash, a source excerpt, line and column numbers, and offsets. Lines and columns are one-based. Offsets and columns use UTF-16 units, and the end of a range is exclusive.
- Snapshot IDs depend on input content, including source, project configurations read during analysis, and dependency declarations. Before analysis finishes, CodeTrail rescans the file list and checks the inputs. It marks the result `stale` if they changed.

Third-party declarations aid type resolution but do not become project source nodes. External references are recorded as `external`. A `complete` status means the analysis produced no errors or warnings; it does **not** mean that every relationship was resolved or the call graph is complete.

## Analysis boundaries

- TS/JS scanning accepts valid UTF-8 `.ts`, `.tsx`, `.js`, and `.jsx` files under the selected directory. Byte order marks are preserved; invalid encodings are explicitly skipped. A `tsconfig` or `jsconfig` supplies compiler options, but its `files`, `include`, and `exclude` settings do not change the scanner's scope. Use `.codetrailignore` to control that scope. For Python, see the [Python guide](docs/Python使用说明.md).
- CodeTrail reads `.gitignore` files in the selected root and its subdirectories, plus `.codetrailignore` at the root. It does not inherit ignore rules from outside that root.
- The scanner always excludes dependencies, build directories, and environment files that may contain secrets. It does not follow source directory links. Type analysis may read dependency declarations inside the selected root, including linked dependencies whose targets remain inside it, and may use CodeTrail's own TypeScript standard library.
- CodeTrail does not read inherited configurations or dependency declarations outside the selected root. Missing inputs produce diagnostics. Analyzing a subproject never implicitly expands the scope to its parent or the whole repository.
- CodeTrail reads at most 64 project configurations within the root. Each project uses its own compiler options; compatible contexts are reused. TypeScript resolves workspace package exports and subpaths. A unique `rootDir`, `outDir`, or `declarationDir` output mapping can lead back to scanned source. CodeTrail does not install dependencies or run builds. Symbols across compiler programs are merged by source location, not guessed from matching names. See the [monorepo validation report](docs/monorepo解析验证记录.md).
- When several configurations share a directory, file ownership must identify one unambiguously. Duplicate workspace package names, conflicting output paths, and cross-root references produce diagnostics. A static call does not prove runtime execution, and virtual method resolution is not a substitute for runtime dispatch analysis.
- CodeTrail reads package selection from the root `pnpm-workspace.yaml`. Changes to it can invalidate snapshots, and it is part of the Git baseline. Its build and install settings are not executed. See the [external acceptance report](docs/外部monorepo验收记录.md) for all six tools and change analysis on TanStack Store.
- Without building, CodeTrail can read a limited set of literal `tsdown` entry settings and explicit `svelte-package` input/output commands, following package exports back to existing source. It does not guess results for plugins, dynamic configurations, output conflicts, or excluded source. Dependency declarations must be prepared explicitly; the analyzer does not download or execute target dependencies.
- CommonJS and dynamic `import` module relationships, complex destructuring bindings, standalone call nodes for constructors, ECMAScript private methods, and full data-flow analysis are outside the current scope.
- Anonymous callbacks have their own lexical owners. Passing a callback as an argument records a rule-based candidate, not a direct call edge from the enclosing function to the callback.
- `traceDependents` traverses reverse dependencies within one snapshot. Git comparisons use `compareSnapshots` and traverse each version separately. All results describe potential static relationships.

## Data and source handling

Static analysis reads the target project without installing its dependencies, running its code, configurations, or plugins, or calling AI or external network services. `analyze` writes an output file only when `--out` is specified. `open` stores graphs, full source, reading progress, and on-demand explanations in CodeTrail's cache. Only enabling AI **and explicitly sending a request** from the explanation view sends the previewed context to the configured endpoint. The request sets `store: false`. Browser fonts and layout assets ship with the build. Store and share exports and caches with the same care as the original source.

Dependencies are pinned, including TypeScript 5.9.3, `ignore` 7.0.5, and Node type definitions 24.10.0. The npm lockfile is checked in. The Compiler API is wrapped by `AnalyzerAdapter`; run the fixture and boundary checks before upgrading. See the [TypeScript Compiler API guide](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API).

The workbench uses Fastify, React, React Flow, and ELK, with versions pinned in `package.json` and the lockfile. Local persistence uses Node's built-in SQLite support; no database service is required.

## Project documentation and user trials

The linked project documents are in Chinese. See the [MVP requirements and technical design](docs/MVP需求与技术方案.md), [UI design notes](DESIGN.md), and validation reports for [phase one](docs/第一阶段验证记录.md), [phase two](docs/第二阶段验证记录.md), [phase three](docs/第三阶段验证记录.md), [phase four](docs/第四阶段验证记录.md), and [phase five](docs/第五阶段验证记录.md).

For a small user trial, start with the [trial plan](docs/用户试用方案.md). Participants use the [three task cards](docs/试用任务卡.md) and [feedback template](docs/用户试用反馈模板.md); facilitators use the [acceptance criteria and scoring guide](docs/试用验收标准.md).

`npm run validate:trial` exercises the MCP workflows for project understanding, source navigation, and change impact on CodeTrail and a pinned TanStack Store checkout. Prepare the external clone and declaration environment first as described in the [external acceptance guide](docs/外部monorepo验收记录.md). Add `-- --project self` or `-- --project tanstack` to select one project. The [dry-run report](docs/试用预跑记录.md) records an engineering check with no model or human participants. User feedback and live-model scores are not yet available.
