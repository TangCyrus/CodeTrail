import { useEffect, useState } from "react";
import { api, messageOf, snapshotPath } from "./api.js";
import { InlineError } from "./ui.js";

export function useReport<T extends { snapshotId: string }>(snapshot: string, suffix: string | null) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>();
  const [attempt, retry] = useState(0);
  const key = suffix && snapshotPath(snapshot, suffix);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void api<T>(key, { signal: controller.signal, timeoutMs: 15000 }).then(data => {
      if (data.snapshotId !== snapshot) throw new Error("返回的分析属于另一份快照。");
      if (!controller.signal.aborted) setState({ key, data });
    }).catch(e => { if (!controller.signal.aborted) setState({ key, error: messageOf(e) }); });
    return () => controller.abort();
  }, [key, snapshot, attempt]);
  const result = key === state?.key ? state : undefined;
  return { data: result?.data, notice: result?.error ? <InlineError message={result.error} retry={() => { setState(undefined); retry(v => v + 1); }}/> :
    !result?.data && key ? <p role="status">正在读取快照分析…</p> : null };
}
