export interface OriginExpr {
  at: number; line: number; label: string; kind: "name"|"literal"|"call"|"operation"|"unknown";
  args?: OriginExpr[]; keywords?: (string | null)[]; unpacked?: boolean;
}
export interface OriginStatement { at: number; line: number; name: string; value: OriginExpr; conditional: boolean }
export interface OriginScope {
  at: number; params: string[] | null; writes: OriginStatement[]; returns: OriginStatement[]; barriers: number[];
  /** Only uncomplicated synchronous bodies can be entered through a call. */
  simple: boolean;
  uncertainNames: string[];
}
export interface OriginUnit { scopes: OriginScope[]; calls: { owner: number; expr: OriginExpr }[] }
