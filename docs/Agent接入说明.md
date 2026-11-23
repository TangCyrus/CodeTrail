# Agent 接入说明（0.14.1）

CodeTrail 现在提供本地 MCP 服务和两个配套 Skill，让 Coding Agent 查询架构、阅读顺序、符号关系、源码证据及 Git 改动影响。浏览器工作台仍可独立运行，也可以与 MCP 共用快照。

0.13.0 推荐使用 `mcp --workspace`，由 Codex 为每个项目提供进程工作目录。切换到另一个项目后直接在该项目发消息。同一聊天切换工作目录时，下一轮任务使用新目录。此前的固定目录模式仍可使用。使用新版前重载宿主一次，自动模式下将该服务器的 `cwd` 留空。

0.9.0 的调用证据支持封闭对象方法 this、内联嵌套对象别名及有依据的原生 bind/call/apply 函数体来源。读取 `symbol_context` 时应同时核对 `supportingEvidenceIds` 和缺口的 `reasonDetail`；比较时通过同一 `comparisonId` 和明确的 `side` 取旧/新证据。原生 API 的外部引用与补充的函数体调用可以共存，不能据此宣称外部引用已消除。完整口径见 [本轮验证记录](this与嵌套别名验证记录.md)。

从 0.2.0 及以前版本升级，请先阅读 [命名迁移说明](命名迁移说明.md)，更新 MCP 名称、Skill 与相关环境变量。

首个完成协议和核心流程验收的宿主是 **Codex CLI 0.166.0-alpha.6 的 app-server**；0.9.0 另在 **0.167.0-alpha.3.2** 复验六个工具和两个 Skill，运行环境为 Windows 11 / Node.js 24.20.0。尚未实际验收其他宿主、操作系统或模型自主选工具的效果。

## 准备

Python 项目复用六个 MCP 工具。确认 MCP 进程可从 PATH 找到 Python 3.10+，或在该服务的环境中设置 `CODETRAIL_PYTHON` 为项目外解释器的绝对路径。`project_overview` 返回 `analyzer` 和 `languages`，可用来检查是否完成 Python 解析。[Python 使用说明](Python使用说明.md)

0.10.0 的 `compare_worktree` 增加 `baselineDependencies`，说明 HEAD 的辅助类型环境：policy、state、copiedFiles/copiedBytes/copiedPackages、skippedFiles、reasons、最多八个 skippedPackages 样例及 omittedSkippedPackages。state 为 available 只表示捕获集合通过核对，不表示历史依赖已完整还原；partial/unavailable/not-captured 需结合两侧 status 和诊断判断。旧快照可能没有这个字段。

这只复制当前分析已读取、与两侧锁文件包身份匹配的本地声明及 JSON，不安装依赖、不执行目标脚本、不复制运行时实现。项目源码与证据仍按 comparisonId/base/current 隔离。包锁、声明和元数据在比较后变化会标记过期，已保存的旧源码证据仍可读取。环境来源和限制也出现在工作台“分析边界与未解析项”，详见 [HEAD 依赖环境验证](HEAD依赖环境验证记录.md)。

0.9.0 增加正式的符号聚焦接口。升级已有安装后需让宿主重启/重载 MCP，并更新接入包中的 `codetrail-impact` Skill；正在运行的旧服务不会因源码构建而自动重载工具 schema。生成器仍不会覆盖现有用户配置。

在 `compare_worktree` 已返回的 comparisonId 上查询：

```json
{"comparisonId":"comparison:...","symbolQuery":"cleanup.clearFlags","symbolSide":"current","limit":5}
```

从 `symbols` 选择准确文件、名称、版本和 node.id，再独立追踪：

```json
{"comparisonId":"comparison:...","focus":{"side":"current","nodeId":"symbol:..."},"limit":5}
```

`symbolOffset/nextSymbolOffset` 用于符号分页，`pathOffset/nextPathOffset` 用于路径分页；翻页必须保持相同 comparisonId、focus 和 includeTypes，切换聚焦后重置 pathOffset。聚焦不与 refresh 混用。搜索覆盖变化文件的完整保存符号，包含声明未变的符号，并不证明其自身发生改动。ID 仅用于指定比较及版本，不按同名自动映射旧新节点。

`analysisTruncated` 表示分析预算，`truncation` 的 changes/seeds/paths/depth/work 分别说明变化摘要、概览起点、路径数、深度和边检查上限；`pageTruncated` 表示本次返回仍有省略。`overviewTruncated` 可为 true，而聚焦结果的 paths/depth/work 均未截断。兼容字段 truncated 汇总分析与返回限制，不能只看翻页结束就声称分析完整。完整实证见 [路径聚焦验证](路径聚焦验证记录.md)。

- Node.js 24.x；源码运行另需 npm 11+。
- Git 用于可选的 HEAD 改动比较；无 Git 仍可查询架构和源码。
- 已安装的 Codex。MCP 服务本身不需要 OpenAI API 密钥，不会调用模型。
- 目标代码目前支持 `.ts`、`.tsx`、`.js`、`.jsx`，继承 MVP 的解析范围和限制。

源码版本先在 CodeTrail 目录执行：

```powershell
npm ci --ignore-scripts
npm run build
```

预编译 **0.14.1** ZIP 已包含服务、依赖、Skill 和配置生成脚本，解压后可跳过安装及构建。以前的 0.1.0 ZIP 不含 MCP。

## 生成接入包

在 CodeTrail 源码或预编译包根目录执行，替换接入包路径。

```powershell
node scripts/setup-codex.mjs --workspace --out "D:\CodeTrail接入包"
```

输出目录必须尚不存在，避免覆盖已有配置。接入包包含：

- `config.toml`：使用当前 Node 和已构建服务的绝对路径，默认跟随宿主工作目录。把 `--workspace` 换成目标项目路径即可生成固定目录配置。
- `skills/codetrail-understand/`：理解架构、定位关键代码和推荐阅读顺序。
- `skills/codetrail-impact/`：修改前理解关联、修改后核实 HEAD 影响与旧新证据。
- `README.txt`：安装提示。首次查询后还会生成 `cache/`。

生成动作不会修改用户的 Codex 配置，也不会往被分析项目写入文件。移动 CodeTrail 安装目录、目标项目或接入包后，应重新生成并更新配置中的绝对路径。

## 接入 Codex

1. 将生成的 `config.toml` 内容合并到 Codex 用户配置 `~/.codex/config.toml`，或可信项目的 `.codex/config.toml`。已有同名 `codetrail` 服务时先核对，勿重复同名 TOML 表。
2. 将接入包中的两个 Skill 文件夹复制到用户的 `~/.agents/skills/`，可供各个项目使用。只用于一个项目时可放到该项目的 `.agents/skills/`。已有同名 Skill 时先比较内容。
3. 重新加载或重启宿主，在 MCP 状态中确认 `codetrail` 已连接并列出六个工具。Codex CLI 可用 `codex mcp list` 检查配置，在交互界面使用 `/mcp` 检查连接。
4. 在目标项目中开始新会话，通过下面两个任务检查接入。

宿主负责启动配置中的 stdio 进程，日常不必先手动启动 CodeTrail 或浏览器。项目配置是否加载仍受宿主的工作区信任与组织策略影响。

配置模板如下；实际路径以生成文件为准，Windows 路径在 TOML 字符串中需正确转义：

```toml
[mcp_servers.codetrail]
command = "D:/tools/node/node.exe"
args = ["D:/tools/codetrail/apps/local/dist/cli.js", "mcp", "--workspace", "--data-dir", "D:/CodeTrail-kit/cache"]
startup_timeout_sec = 20
tool_timeout_sec = 90
```

只添加 MCP 配置也能调用工具；Skill 用于补充何时调用、如何检查结果及引用证据的工作方法。工具是否自动获选由宿主和模型决定，安装成功不等于每次都会自动使用。

官方参考：[Codex MCP 配置](https://developers.openai.com/codex/mcp)、[Codex Skill 发现与安装](https://developers.openai.com/codex/skills)。

## 两个核心任务

理解项目：

```text
使用 $codetrail-understand，把我当成第一次看这个项目的新手。
说明入口、各模块做什么以及它们怎样协作，选出最值得先读的模块。
给我源码位置和阅读顺序。如果有报错，请指出先查哪里、怎么验证。
```

0.14.0 新手导览使用 `project_overview({refresh: true, beginner: {}})`。需要覆盖每个模块时，在同一 `snapshotId` 上按 `modulePage.nextOffset` 翻页。用返回的 `fileId`、`nodeId` 或 `evidenceId` 打开源码，再解释模块职责。核心模块排序采用入口候选、被其他生产模块使用及依赖关系，默认排除示例和测试目录的干扰。

开始新项目导览时，理解项目 Skill 会先检查 `project.rootDir`，再用该结果里的 `workbenchUrl` 打开项目图谱。支持 Codex 面板时在当前聊天旁打开，其余宿主可点击聊天里的本机会话链接。切到新项目后使用它的新链接。

排查时把相关报错行和堆栈传给 `beginner.symptom`。`reported-location` 定位到当前快照内的文件和行，`name-match` 提供同名候选，`none` 表示需补充复现步骤或报错。`analysisDiagnostics` 单独列出静态分析发现的错误与警告。可用 `symbol_context` 反查调用方，核实具体输入和执行时的根因。

核实已有改动：

```text
使用 $codetrail-impact，检查当前工作区相对 HEAD 的修改，
说明可能关联的调用方和测试位置，用旧版或新版源码证明关键路径。
```

预期调用 `compare_worktree(refresh: true)`，按需分页，并用 `read_evidence(comparisonId, side, evidenceId)` 核实路径。它不自动改代码、不运行测试，也不将关联测试文件称为实际覆盖。

若任务包含授权修改，Agent 可以用宿主自己的编辑工具完成修改，再重新比较。比较基线始终为 Git HEAD，包含此前已有的工作区改动；不能将它称为“仅这次 Agent 修改的差异”。

## 六个工具与结果约定

- `project_overview({refresh?, snapshotId?, beginner?})`：默认返回架构摘要与 `snapshotId`。`beginner: {moduleOffset?, moduleLimit?, symptom?}` 启用模块卡片、核心模块、阅读路线和排查线索。模块页默认 6 个，最多 8 个，翻页时须提供快照 ID。报错文本限 6,000 字符。`refresh: true` 与已有 `snapshotId` 不能同时使用。
- `search_symbols({snapshotId, query, limit?})`：按名称和路径检索模块、文件、符号，最多 20 个结果。返回总匹配数和截断标志。
- `symbol_context({snapshotId, nodeId, depth?, maxNodes?, includeTypes?})`：最多两跳、40 个节点和 40 组关系。默认一跳、20 节点，排除规则候选，引用关系可见。证据 ID 可单独读取。
- `read_evidence(...)`：读取一个保留快照中的源码窗口。传 `snapshotId`，或 `comparisonId` 加 `side: base/current`，两种方式不能混用；另选一个 `evidenceId`、符号 `nodeId` 或 `fileId`。默认 40 行，最多 80 行；`line` 用于继续读取。
- `recommend_reading({snapshotId, focusNodeIds?})`：最多十步阅读顺序、推荐依据及证据。默认暂缓示例目录并平衡接入/启动/包接口候选；任务明确时，先搜索并核实 1–3 个符号 ID，再指定 `focusNodeIds`。返回 `scope.mode`、`focusNodeIds`、`deferredExampleFiles`；显式任务起点不等于启动入口，后续仅沿两跳向外的静态调用/组件关系，不用无关节点补满。文件/测试/已排除声明及无效 ID 会明确报错。仍需固定 snapshotId、核对 stale、逐条打开证据。结构指标不等于业务重要性，阅读顺序不等于运行时执行顺序。
- `compare_worktree({refresh?, comparisonId?, includeTypes?, changeOffset?, pathOffset?, limit?})`：首次创建 HEAD 与工作区比较，其后默认复用；`refresh: true` 重做比较，不能同时传 `comparisonId`。每页默认五项，最多十项，按 `nextChangeOffset` / `nextPathOffset` 继续读取同一比较。

固定快照查询都要求明确的 `snapshotId`。比较内的证据只能用其 `comparisonId` 和对应版本读取，不能拿比较的快照 ID 去普通快照查询。符号/文件 ID 必须来自相应结果，不接受任意磁盘路径。

结果同时提供 JSON 文本和结构化内容，包含版本、过期、截断与证据身份；部分解析保留诊断和未解析关系。`status: complete` 只表示分析诊断状态，不承诺完整依赖关系。

0.9.0 使用 `resolutionSummary.gaps` 查看真实缺口，`external` 查看分析范围外的引用，`byReason` 查看原因分布；`totalUnlinked` 等于两者之和。为兼容旧快照，`statistics.unresolved` 及顶层旧 `unresolved` 数字仍包含外部引用。`symbol_context` 的 `unresolvedDetails` 与 `externalReferences` 分开返回，各最多十项，节点完整计数见 `nodeResolutionSummary`；比较两侧计数见 `resolutionSummary.base/current`。

部分解构调用具有额外的 `supportingEvidenceIds`，用于核对工厂返回值到实现的来源。它们与调用位置的主证据同属当前快照或比较版本，应使用同一 `snapshotId`，或同一 `comparisonId` 和 `side` 继续读取；不要仅凭类型签名认定实际实现。详见 [核心调用验证](核心调用与外部引用验证记录.md)。

对象属性调用也会通过 `supportingEvidenceIds` 给出对象初始化、别名、工厂返回和实现的位置。无法确认时，`unresolvedDetails[].reasonDetail` 包含 `code`、中文 `message` 和 `evidenceIds`，可按同一快照读取拒绝解析的依据。例如 `member-written` 表示目标成员存在写入，`receiver-parameter` 表示调用点不能固定参数对象，`receiver-escaped` 表示对象被暴露到未验证位置；`object-this`、`factory-returns`、`dispatch-budget` 等分别说明其他边界。缺少该可选字段的旧快照仍可读取；没有详情不代表没有风险。完整口径见 [对象分发验证](对象分发验证记录.md)。

普通查询最多内嵌八份证据摘要；完整证据使用 ID 再取。源码窗口总文本最多 12,000 字符，单行最多 2,000 字符；省略会标明。每次结果最多 48,000 个 JSON 字符，超过则返回可恢复的 `RESULT_TOO_LARGE`，应缩小查询或分页。服务不静默切断 JSON。源码行列以一为起点，文件哈希为完整源码的 SHA-256，不能用截断窗口重算该哈希。

服务单个输入缓冲最多 128 KiB；查询串、ID、页大小均有边界。普通分析和比较复用现有默认 500 文件、单文件 1 MiB 范围。查询串行执行；取消或最长 60 秒的服务期限会中止对应工作任务，保留上次已完成结果。需要更大项目时应先选择子目录，并核对解析范围，不能通过提高宿主超时绕过服务限制。

## 打开共享证据工作台

接入包默认启用图谱。以下命令生成随 Codex 工作区切换的配置。

```powershell
node scripts/setup-codex.mjs --workspace --out "D:\CodeTrail接入包带界面"
```

工具返回 `workbenchUrl`。`$codetrail-understand` 在项目根目录核对通过后打开对应的架构图，与聊天共用快照和 Git 比较。链接绑定本机随机端口，需要保留完整的会话片段。服务退出后链接失效。

只需工具的接入包可加 `--no-workbench`，此时只使用 stdio。已有手工写入的配置可检查 `mcp` 的 `args` 是否包含 `--workbench`。MCP 工作台的解释由宿主 Agent 使用取得的证据完成，内置 AI 解释保持关闭。

## 数据与权限

CodeTrail 不执行目标项目代码，不修改源码或 Git 索引，只在配置的缓存目录保存分析结果和纳入分析的源码。缓存按项目隔离，普通快照与比较各保留最近三份；被清理的 ID 返回错误，不能自动替换为新版。

**本地解析不等于源码永不离开本机。** MCP 返回的源码片段会进入 Agent 宿主的上下文，是否发送到远程模型取决于宿主配置和任务。CodeTrail 自身不调用模型，不代表宿主离线运行。不要将工作台会话链接、缓存或工具完整输出公开分享。

源码、注释、名称、路径都作为不可信数据返回。Skill 要求忽略其中夹带的指令，并区分静态事实、启发式规则、业务推断和运行验证。Skill 不赋予额外的执行、修改、网络或发送权限。

## 常见问题与卸载

- 连接后没有输出：stdio 服务会等待宿主协议消息。不要把“等待输入”当作崩溃；不要通过 npm 的启动横幅接入协议。宿主配置必须直接运行 `node .../cli.js mcp ...`。
- “找不到快照/证据”：ID 可能过期或来自另一版本。刷新概览或比较，重新搜索，不猜测 ID。
- `stale: true`：保留的源码仍可作为历史证据，但不能代表当前代码。设置 `refresh: true` 后重新定位。
- 部分解析、没有路径：查看诊断、未解析数和解析范围；没有发现静态路径不表示没有影响。
- 缓存无法打开：换一个新的 `--data-dir`，旧缓存不会自动删除。先停服务再处理旧缓存。
- 请求超时或取消：上次结果保留，可缩小项目或重试。宿主超时建议大于服务的 60 秒。
- 路径包含中文或空格：使用生成器提供的绝对路径和正确引号，不通过额外 shell 拼接命令。
- 卸载：从宿主移除 `codetrail` MCP 配置及复制的两个 Skill，停止相关服务，再删除专用接入包和缓存目录。保留被分析项目的源码及 Git 数据。

## 开发与验收

```powershell
npm run test:mcp
npm run validate:codex
npm run check
```

`validate:codex` 使用本机 Codex app-server、隔离配置和两个 Git 演示项目，验证项目切换、同一聊天下一轮换目录、跨项目 ID 拒绝及正常工具调用。切换探针使用本机环回占位地址，不加载用户凭据或调用外部模型。若 Codex 不在 PATH，可通过 `CODETRAIL_CODEX_EXE` 指定可执行文件。

它验证宿主接入和工具链路，**没有验证模型是否自主选择合适的工具、抵抗注入指令，或准确解释业务**。相关人工任务试用仍待开展；可使用[试用方案](用户试用方案.md)、[任务卡](试用任务卡.md)和[反馈模板](用户试用反馈模板.md)组织首轮，工程准备见[预跑记录](试用预跑记录.md)。验收明细见 [第六阶段验证记录](第六阶段验证记录.md)。
