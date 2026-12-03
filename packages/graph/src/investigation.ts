import { isTestSourcePath, type ExplorerNode, type InvestigationPlan, type InvestigationStep } from "@codetrail/shared";
import type { ProjectExplorer } from "./explorer.js";
import { readSimpleReturn } from "./return-expression.js";

type Place = InvestigationStep["location"];
interface Lead extends Omit<Place, "line"> { line?: number; nodeId?: string }
interface Candidate { id: string; name: string; location: Place; reason: string; score: number }
interface Topic { trigger: RegExp; words: string[]; check: string }

// Vocabulary translates reported symptoms into search terms. Every suggestion still needs a match in this snapshot.
const topics: Topic[] = [
  { trigger: /金额|总价|价格|单价|折扣|结算|\b(price|total|amount|discount)\b/i, words: ["total","price","pricing","amount","discount","checkout","金额","价格","总价"], check: "用出现问题的那笔数据重算一次，比较进入此处的数值、计算结果和页面显示值。" },
  { trigger: /库存|缺货|剩余数量|\b(stock|inventory)\b/i, words: ["stock","inventory","available","quantity","库存"], check: "用同一商品核对操作前的数量、此次增减量和操作后的结果。" },
  { trigger: /登录|认证|授权|令牌|权限|\b(401|403|login|auth|token)\b/i, words: ["login","auth","authenticate","authorize","session","permission","token","登录","权限"], check: "核对失败请求经过的身份检查、凭据是否存在、检查返回值和拒绝条件。" },
  { trigger: /请求|接口|超时|网络|\b(fetch|http|timeout|network)\b/i, words: ["fetch","request","http","client","timeout","retry","请求","超时"], check: "核对失败请求的参数、返回状态和超时或重试分支，记录首先出现异常的环节。" },
  { trigger: /点击|按钮|点了|提交|没反应|\b(click|submit)\b/i, words: ["click","submit","handler","dispatch","button","提交","点击"], check: "复现一次操作，先确认是否到达这里，再核对传入参数和下一次调用是否发生。" },
  { trigger: /空白|白屏|渲染|不显示|列表|\b(render|blank|list)\b/i, words: ["render","view","list","display","layout","列表","渲染"], check: "先看传入的数据是否为空，再检查加载、错误和空状态分别进入了哪个显示分支。" },
  { trigger: /一直加载|一直转圈|卡住|加载失败|刷新后|\b(stuck|loading)\b/i, words: ["loading","load","refresh","pending","retry","加载","刷新"], check: "复现后检查加载状态何时开始、由哪条成功或失败分支结束，以及重复触发时旧请求是否仍在影响结果。" },
  { trigger: /保存|持久化|写入|丢失|\b(save|persist|storage)\b/i, words: ["save","persist","write","store","storage","保存","写入"], check: "核对写入的标识和值，再用同一标识读取，确认问题发生在保存前还是读回时。" },
  { trigger: /模块找不到|无法导入|找不到模块|cannot find module|ModuleNotFoundError|ImportError/i, words: ["import","resolve","module","resolver","导入"], check: "核对报错中的模块名、导入语句和项目依赖配置，并检查快照的解析诊断。" },
];
const features: [RegExp,string[]][] = [
  [/订单|\borders?\b/i,["order","orders","订单"]], [/搜索|检索/i,["search","query","搜索"]],
  [/图谱|关系图/i,["graph","diagram","图谱"]], [/加载|刷新/i,["load","loading","refresh","加载","刷新"]],
  [/支付|付款/i,["payment","pay","支付"]], [/文件上传|上传/i,["upload","上传"]],
  [/缓存/i,["cache","缓存"]], [/用户|账号/i,["user","account","用户"]],
];
const generic = new Set("error typeerror exception failed failure issue bug undefined null cannot not the and does work working wrong incorrect unexpected invalid found function class return file line false true 报错 错误 失败 异常".split(" "));
const words = (s:string) => s.replace(/([\p{Ll}\d])([\p{Lu}])/gu,"$1 $2").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const brief = (s:string) => s.length > 140 ? s.slice(0,139)+"…" : s;

function emittedStrings(line: string): string[] {
  const emit = /^(?:if\s*\([^"'{};]*\)\s*\{?\s*)?((?:throw|raise)\s+.*|(?:console|logger|logging|toast)\.(?:error|warn|warning|exception)\s*\(.*)/.exec(line.trim());
  if (!emit) return [];
  return Array.from(emit[1]!.matchAll(/(["'`])([^"'\n`]+?)\1/g), m => m[2]!);
}

/** Offer a few short, static message literals, at most one per captured source file. */
export function triageMessages(model: ProjectExplorer, read: (fileId: string) => string | null) {
  const messages: { text: string; path: string; line: number }[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  const files = model.snapshot.files.filter(f => f.parseStatus === "ok" && !isTestSourcePath(f.path))
    .sort((a,b) => Number(/^(examples?|fixtures|demos?)\//.test(a.path)) - Number(/^(examples?|fixtures|demos?)\//.test(b.path)));
  for (const file of files.slice(0, 180)) {
    if (bytes + file.bytes > 3 * 1024 * 1024) continue;
    bytes += file.bytes;
    const lines = read(file.id)?.split(/\r\n|\n|\r/);
    if (!lines) continue;
    for (const [i, line] of lines.entries()) {
      const text = emittedStrings(line).find(s => s.length >= 4 && s.length <= 120 && !s.includes("${") && !s.includes("\\") &&
        (/\p{Script=Han}/u.test(s) || /[a-z].*\s.*[a-z]/i.test(s)) && !seen.has(s));
      if (text) { messages.push({ text, path: file.path, line: i + 1 }); seen.add(text); break; }
    }
    if (messages.length === 4) break;
  }
  return messages;
}

export function investigate(model: ProjectExplorer, symptom: string, reported: Lead[], named: Lead[],
  declarations: Map<string,string>, read?: (fileId:string)=>string|null): InvestigationPlan {
  const {snapshot}=model;
  const files=new Map(snapshot.files.map(f=>[f.id,f]));
  const proofMap=new Map(snapshot.evidence.map(p=>[p.id,p]));
  const byId=new Map(snapshot.symbols.map(s=>[s.id,s]));
  const clean=symptom.split(/\r?\n/).filter(s=>!/^\s*(?:at\s|File\s+["']|Traceback)/.test(s) && !/\.(?:[jt]sx?|py):\d+(?::\d+)?\)?\s*$/i.test(s)).join("\n").trim();
  const active=topics.filter(t=>t.trigger.test(clean));
  const check=active[0]?.check ?? "用同一次复现核对这里收到的输入、实际走过的分支和输出，记录第一次与预期不同的位置。";
  const candidates: Candidate[]=[];
  let kind:InvestigationPlan["kind"]="unknown", messageScanLimited=false;
  function fromLead(lead:Lead,reason:string) {
    const node=model.nodes.get(lead.nodeId??lead.fileId);
    candidates.push({id:node?.id??lead.fileId,name:node?.name??lead.path,location:{fileId:lead.fileId,path:lead.path,line:lead.line??1,...(lead.evidenceId?{evidenceId:lead.evidenceId}:{})},reason,score:0});
  }
  if(reported.length) {
    kind="stack";
    reported.forEach(l=>fromLead(l,"报错堆栈直接指向当前快照的这个位置。"));
  } else {
    // Prefer an actual emitted message over a translated keyword or a path hint.
    const needles=clean.split(/\r?\n/).flatMap(s=>[s.trim().replace(/^(?:[\w.]*Error|Exception)\s*:\s*/i,""),
      s.split(/(?:提示|报错信息|错误信息|弹出)\s*[：:]?\s*/).at(-1)!.trim(),
      ...Array.from(s.matchAll(/["“「]([^"”」\n]{2,160})["”」]/g),m=>m[1]!)])
      .filter(s=>s.length>=2 && s.length<=180 && !generic.has(s.toLowerCase()) && /[\p{L}]/u.test(s)).slice(0,6);
    const missing=/\b(?:cannot find (?:module|package)|no module named)\s+['"]([^'"\r\n]+)['"]/i.exec(clean)?.[1];
    if(missing){
      for(const edge of snapshot.unresolved){
        if(edge.kind!=="IMPORTS")continue;
        const proof=proofMap.get(edge.evidenceId),file=proof && files.get(proof.fileId);
        if(!proof||!file)continue;
        const spec=proof.excerpt.trim().replace(/^['"]|['"]$/g,"");
        const imported=file.language==="py" ? /^(?:(?:from|import)\s+)?([\w.]+)/.exec(spec)?.[1] : spec;
        if(imported!==missing && !imported?.startsWith(missing+(file.language==="py"?".":"/")))continue;
        candidates.push({id:edge.from,name:missing,reason:`此处导入 ${brief(imported)}，快照内未定位到目标实现。`,score:0,
          location:{fileId:file.id,path:file.path,line:proof.range.start.line,evidenceId:proof.id}});
      }
      if(candidates.length)kind="dependency";
    }
    if(read && needles.length && !missing) {
      let bytes=0, count=0;
      for(const file of [...snapshot.files].sort((a,b)=>Number(isTestSourcePath(a.path))-Number(isTestSourcePath(b.path)))) {
        if(count>=180 || candidates.length>=12){messageScanLimited=true;break;}
        if(bytes+file.bytes>3*1024*1024){messageScanLimited=true;continue;}
        bytes+=file.bytes;count++;
        const source=read(file.id);
        if(!source || !needles.some(s=>source.includes(s)))continue;
        const lines=source.split(/\r\n|\n|\r/);
        for(let i=0;i<lines.length && candidates.length<12;i++){
          const literal=emittedStrings(lines[i]!);
          const match=needles.find(s=>literal.some(str=>str.includes(s)));
          if(!match)continue;
          const owner=snapshot.symbols.filter(s=>s.fileId===file.id && s.range.start.line<=i+1 && s.range.end.line>=i+1 && ["function","method","class"].includes(s.kind))
            .sort((a,b)=>(a.range.endOffset-a.range.startOffset)-(b.range.endOffset-b.range.startOffset))[0];
          candidates.push({id:owner?.id??file.id,name:owner?.qualifiedName??file.path,location:{fileId:file.id,path:file.path,line:i+1},score:0,reason:`异常或日志语句中出现了原文「${brief(match)}」。`});
        }
      }
    }
    if(candidates.length){if(kind!=="dependency")kind="message";}
    else if(!missing && named.length){kind="symbol";named.forEach(l=>fromLead(l,"问题描述中出现了这个文件或符号的准确名称。"));}
    else if(!missing) {
      const dictionary=new Map<string,number>();
      for(const w of words(clean))if(w.length>=3 && !generic.has(w))dictionary.set(w,3);
      for(const t of active)for(const w of t.words)dictionary.set(w,2);
      for(const [pattern,terms] of features)if(pattern.test(clean))for(const w of terms)if(!dictionary.has(w))dictionary.set(w,1);
      for(const node of model.nodes.values()){
        if(!node.fileId || !["function","method","class"].includes(node.kind))continue;
        const nameTokens=new Set(words(node.name.split(".").at(-1)!)),sigTokens=new Set(words(node.signature??""));
        const fileTokens=new Set(words(node.path.split("/").at(-1)!));
        let score=0; const hits:string[]=[];
        for(const [w,weight] of dictionary){
          const field=nameTokens.has(w)?"符号":fileTokens.has(w)?"文件名":sigTokens.has(w)?"签名":null;
          if(field){score+=weight*(field==="符号"?6:field==="文件名"?3:1);hits.push(`${field}含 ${w}`);}
        }
        if(!score)continue;
        const proof=declarations.get(node.id);
        score-=isTestSourcePath(node.path)?8:0;
        candidates.push({id:node.id,name:node.name,location:{fileId:node.fileId,path:node.path,line:node.range?.start.line??1,...(proof?{evidenceId:proof}:{})},
          score,reason:`按现象匹配到当前项目：${hits.slice(0,3).join("、")}。这是排查候选。`});
      }
      candidates.sort((a,b)=>b.score-a.score||a.location.path.localeCompare(b.location.path)||a.location.line-b.location.line);
      if(candidates.length)kind="symptom";
    }
  }

  function plan(c:Candidate){
    const symbol=byId.get(c.id), file=files.get(c.location.fileId);
    const first:InvestigationStep={title:kind==="stack"?"核对报错现场":kind==="message"?"检查触发提示的条件":kind==="dependency"?"核对导入位置":"核对这段实现",reason:c.reason,check,
      location:c.location,nodeId:c.id};
    // A simple return gives a more actionable location than the declaration header.
    if(symbol && file && read && (kind==="symptom"||kind==="symbol")){
      const src=read(file.id), ret=src && readSimpleReturn(src,symbol,file.language);
      if(src && ret){
        const line=src.slice(0,ret.startOffset).split(/\r\n|\r|\n/).length;
        first.location={fileId:file.id,path:file.path,line};
        first.check=`先核对返回表达式 ${brief(ret.expression)}。${check}`;
        if(/\breturn[ \t]+$/.test(src.slice(0,ret.startOffset))) first.returnTarget=symbol.name+" 返回值";
      }
    }
    const steps=[first];
    function addNeighbor(direction:"in"|"out"){
      const incoming=direction==="in";
      const relations=snapshot.relations.filter(e=>e.origin==="static" && (e.kind==="CALLS"||e.kind==="RENDERS") && (incoming?e.to:e.from)===c.id && e.to!==e.from);
      const seen=new Set<string>();
      const options=relations.flatMap(e=>{
        const p=proofMap.get(e.evidenceId),other=model.nodes.get(incoming?e.from:e.to),f=p&&files.get(p.fileId);
        if(!other||!p||!f||seen.has(other.id))return [];
        seen.add(other.id);
        const relevant=active.some(t=>words(other.name).some(word=>t.words.includes(word)));
        return [{e,p,f,other,relevant}];
      }).sort((a,b)=>Number(isTestSourcePath(a.f.path))-Number(isTestSourcePath(b.f.path))||Number(b.relevant)-Number(a.relevant)||a.f.path.localeCompare(b.f.path)||a.p.range.start.line-b.p.range.start.line);
      const best=options[0];
      if(!best)return;
      const {e,p,f,other}=best;
      steps.push({title:incoming?"回到调用现场检查输入":"沿下游检查处理结果",
        reason:`${incoming?other.name:c.name} 在此处${e.kind==="RENDERS"?"使用组件":"调用"} ${incoming?c.name:other.name}。`,
        check:incoming?`核对 ${brief(other.name)} 在此处传入的值，确认进入 ${brief(c.name)} 前是否已经异常。`:
          `核对传给 ${brief(other.name)} 的数据，并比较处理前后的结果。`,
        location:{fileId:f.id,path:f.path,line:p.range.start.line,evidenceId:p.id},nodeId:other.id});
    }
    addNeighbor("in");addNeighbor("out");
    return {name:brief(c.name),steps};
  }
  const prompt=active.length?"请补充出问题的页面或操作、预期和实际结果，以及原始提示中的一句话。":"请补充具体操作、异常字段或按钮名称，或粘贴完整报错与项目内文件行号。";
  return {kind,candidates:candidates.slice(0,5).map(plan),hiddenCandidates:Math.max(0,candidates.length-5),messageScanLimited,prompt};
}
