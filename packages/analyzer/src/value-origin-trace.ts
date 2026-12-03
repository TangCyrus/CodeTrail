import { spawnSync } from "node:child_process";
import path from "node:path";
import type { AnalysisSnapshot, OriginStep, SourceFileRecord, SymbolRecord, ValueOrigin } from "@codetrail/shared";
import { interpreter } from "./python.js";
import { PYTHON_ORIGIN } from "./python-origin.js";
import { tsOriginUnit } from "./ts-origin.js";
import type { OriginExpr, OriginScope, OriginUnit } from "./origin-ir.js";

interface Frame { file: SourceFileRecord; scope: OriginScope; symbol?: SymbolRecord; entry?: Site }
interface Site { frame: Frame; call: OriginExpr; skip: number }

/** Follow value bindings in saved source. Carry the invoking call through a return to avoid mixing callers. */
export function traceValueOrigin(snapshot:AnalysisSnapshot,file:SourceFileRecord,line:number,target:string,read:(id:string)=>string|null):ValueOrigin {
  const symbols=new Map(snapshot.symbols.map(s=>[s.id,s]));
  const files=new Map(snapshot.files.map(f=>[f.id,f]));
  const proofs=new Map(snapshot.evidence.map(p=>[p.id,p]));
  const bySite=new Map<string,Set<string>>(), incoming=new Map<string,{fileId:string;at:number}[]>();
  for(const edge of snapshot.relations){
    if(edge.kind!=="CALLS"||edge.origin!=="static"||edge.resolution==="value-origin") continue;
    const p=proofs.get(edge.evidenceId);
    if(!p) continue;
    const key=p.fileId+":"+p.range.startOffset;
    const ids=bySite.get(key)??new Set<string>();ids.add(edge.to);bySite.set(key,ids);
    const sites=incoming.get(edge.to)??[];sites.push({fileId:p.fileId,at:p.range.startOffset});incoming.set(edge.to,sites);
  }
  const cache=new Map<string,OriginUnit|null>();
  const deadline=Date.now()+5000;
  let limited=false, emitted=0,bytes=0;
  function unit(f:SourceFileRecord) {
    if(cache.has(f.id)) return cache.get(f.id);
    if(cache.size>=12||Date.now()>=deadline||(bytes+=f.bytes)>2*1024*1024){limited=true;return null;}
    const source=f.parseStatus==="ok"?read(f.id):null;
    let out:OriginUnit|null=null;
    if(source!==null && f.language==="py"){
      const exe=interpreter(snapshot.rootDir,snapshot.rootDir);
      if(exe){
        const run=spawnSync(exe,["-I","-S","-B","-X","utf8","-c",PYTHON_ORIGIN],{
          cwd:path.dirname(exe),input:JSON.stringify([source]),encoding:"utf8",windowsHide:true,timeout:Math.max(1,Math.min(2000,deadline-Date.now())),maxBuffer:4*1024*1024,
        });
        if(!run.error&&run.status===0) out=JSON.parse(run.stdout)[0]; else limited=true;
      }
    } else if(source!==null) out=tsOriginUnit(f.path,source);
    cache.set(f.id,out);return out;
  }
  function node(f:SourceFileRecord,l:number,text:string):OriginStep {return {text,location:{fileId:f.id,path:f.path,line:l},inputs:[]};}
  function frame(f:SourceFileRecord,s:OriginScope):Frame {
    const symbol=snapshot.symbols.find(item=>item.fileId===f.id && item.range.startOffset===s.at && (item.kind==="function"||item.kind==="method"));
    return {file:f,scope:s,...(symbol?{symbol}:{})};
  }
  function evaluate(ctx:Frame,e:OriginExpr,depth:number,seen:Set<string>):OriginStep {
    const step=node(ctx.file,e.line,e.label);
    function stop(reason:string){step.boundary=reason;return step;}
    const key=ctx.file.id+":"+ctx.scope.at+":"+e.at+":"+e.kind+":"+e.label;
    if(seen.has(key)) return stop("遇到循环来源。");
    if(++emitted>=60 || depth>=12 || Date.now()>=deadline){limited=true;return stop("已达本次追踪预算。");}
    const trail=new Set(seen).add(key);
    function add(child:Frame,expr:OriginExpr,label:string){
      if(emitted>=60){limited=true;step.boundary="其余来源已截断。";return;}
      const next=evaluate(child,expr,depth+1,trail);next.text=label+next.text;step.inputs.push(next);
    }
    if(e.kind==="literal") return step;
    if(e.kind==="operation"){for(const arg of e.args??[])add(ctx,arg,"操作数 · ");return step;}
    if(e.kind==="call"){
      const ids=bySite.get(ctx.file.id+":"+e.at);
      const s=ids?.size===1?symbols.get([...ids][0]!):undefined;
      if(!s||e.unpacked||s.kind==="method") return stop("调用目标或接收者绑定不明确。");
      const f=files.get(s.fileId)!,sc=unit(f)?.scopes.find(v=>v.at===s.range.startOffset);
      if(!sc?.simple || sc.returns.length!==1 || sc.barriers.length || sc.returns[0]!.conditional) return stop("只有简单同步函数的唯一直接返回值可继续追踪。");
      add({...frame(f,sc),entry:{frame:ctx,call:e,skip:0}},sc.returns[0]!.value,`${s.name} 的返回值 · `);return step;
    }
    if(e.kind!=="name") return stop("该表达式的值需结合运行时或其他源码核实。");
    if(ctx.scope.uncertainNames.includes(e.label)) return stop("该名称可能被重新绑定，需核对捕获、导入或其他写入。");
    // A nested RHS is evaluated before its containing assignment takes effect.
    const writes=ctx.scope.writes.filter(w=>w.name===e.label && w.at<e.at && w.value.at!==e.at && !(w.at<=e.at && contains(w.value,e.at)));
    const last=writes.at(-1);
    if(last?.conditional || ctx.scope.barriers.some(at=>at<e.at && at>=(last?.at??-1))) return stop("途中存在分支、其他写入或作用域边界。");
    if(last){add(ctx,last.value,`L${last.line} 赋值 · `);return step;}
    const param=ctx.scope.params?.indexOf(e.label)??-1;
    if(param<0||!ctx.symbol||!ctx.scope.simple) return stop("没有找到可确认的局部赋值或形参绑定。");
    let invoked=ctx.symbol,skip=0;
    if(invoked.kind==="method"){
      const parent=symbols.get(invoked.parentId);
      if(ctx.file.language!=="py"||invoked.name!=="__init__"||!parent||parent.signature!==`class ${parent.name}()`||
        snapshot.symbols.some(s=>s.parentId===parent.id&&s.name==="__new__"))return stop("方法接收者需进一步核实。");
      invoked=parent;skip=1;
    }
    function bind(site:Site){
      const {call}=site, idx=param-site.skip;
      if(idx<0||call.unpacked){step.boundary="存在隐式接收者或展开参数。";return;}
      const args=call.args??[], names=call.keywords??[];
      const named=names.indexOf(e.label);
      const arg=named>=0?args[named]:!names[idx]?args[idx]:undefined;
      if(!arg){step.boundary="此调用使用缺省或未映射参数。";return;}
      add(site.frame,arg,`传给 ${e.label} 的实参 · `);
    }
    if(ctx.entry) bind(ctx.entry);
    else {
      const sites=incoming.get(invoked.id)??[];
      for(const site of sites.slice(0,5)){
        const f=files.get(site.fileId)!,u=unit(f);
        const c=u?.calls.find(v=>v.expr.at===site.at);
        const owner=c&&u?.scopes.find(v=>v.at===c.owner);
        if(!c||!owner||bySite.get(f.id+":"+site.at)?.size!==1){step.boundary="部分调用现场无法还原。";continue;}
        bind({frame:frame(f,owner),call:c.expr,skip});
      }
      if(sites.length>5){limited=true;step.boundary="显示前五处静态调用现场。";}
    }
    if(!step.inputs.length&&!step.boundary)return stop("快照内没有可确认的调用实参。");
    return step;
  }
  const root=node(file,line,target);
  const matches=(unit(file)?.scopes??[]).flatMap(s=>{
    const writes=s.writes.filter(w=>w.line===line&&w.name===target);
    const owner=frame(file,s).symbol;
    const returns=owner && target===owner.name+" 返回值" ? s.returns.filter(w=>w.line===line) : [];
    return [...writes,...returns].map(w=>({s,w}));
  });
  if(matches.length===1){
    const {s,w}=matches[0]!;
    root.inputs.push(evaluate(frame(file,s),w.value,0,new Set()));
    if(w.conditional) root.boundary="此写入位于条件或嵌套代码中，仅展示该语句的输入。";
  }else root.boundary=matches.length?"同一行存在多个候选写入。":"未能定位可追踪的简单写入或返回值。";
  return {snapshotId:snapshot.id,root,limited};
}
function contains(e:OriginExpr,at:number):boolean {return e.at===at || !!e.args?.some(a=>contains(a,at));}
