// The dashboard's REST client (spec 09 §9.1): POST /api/v1/op/<name> with the op's JSON input, which
// answers a Result envelope. Calls are typed by the op registry (types.ts) and carry `X-Fr-Client:
// dashboard` (design c6 D18), so the jobs they start are the dashboard's. The body is always
// application/json, which the web guard requires of mutations (D9). DOM-free: fetch is injected, so the
// tests run in node.

import { CLIENT_HEADER, type ErrorCode, type JobOrigin, type OpName, type Remediation, type ToolError } from '@fractonica/protocol/client';

import type { OpInput, OpOutput } from './types.ts';

/** A failed op: the hub's ToolError, or HUB_UNREACHABLE when no answer came. */
export class OpError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly hint?: string;
  readonly remediation: Remediation[];
  readonly details?: Record<string, unknown>;
  /** The Result's cursor, when the hub answered. */
  readonly cursor?: string;

  constructor(err: ToolError, cursor?: string) {
    super(err.message);
    this.name = 'OpError';
    this.code = err.code;
    this.retryable = err.retryable;
    this.hint = err.hint;
    this.remediation = err.remediation ?? [];
    this.details = err.details;
    this.cursor = cursor;
  }

  /** The error as the hub sent it (what job errors and the wizard read). */
  toToolError(): ToolError {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.remediation.length ? { remediation: this.remediation } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

/** Any failure as an OpError: a thrown one, or a failed job's `error` ({code, message, …}). */
export function asOpError(err: unknown): OpError {
  if (err instanceof OpError) {
    return err;
  }
  const e = err as { code?: unknown; message?: unknown } | null | undefined;
  return typeof e?.code === 'string' && typeof e.message === 'string' && !(err instanceof Error)
    ? new OpError(err as ToolError)
    : new OpError({ code: 'INTERNAL', message: err instanceof Error ? err.message : String(err), retryable: false });
}

/** The hub does not have this op (a hub of another version answers `NOT_FOUND unknown op <name>`). */
export function opMissing(err: unknown): boolean {
  return err instanceof OpError && err.code === 'NOT_FOUND' && err.message.startsWith('unknown op ');
}

/** The steps a person can take: the hint, each remediation's human text, else its CLI command. */
export function remedies(err: Pick<ToolError, 'hint' | 'remediation'>): string[] {
  const out: string[] = [];
  if (err.hint) {
    out.push(err.hint);
  }
  for (const r of err.remediation ?? []) {
    const line = r.human ?? (r.cli ? `run \`${r.cli}\`` : r.tool ? `use ${r.tool}` : undefined);
    if (line && !out.includes(line)) {
      out.push(line);
    }
  }
  return out;
}

/**
 * The steps for a person on a page: the hint and each remediation's human text. A CLI command only when nothing else
 * is said, and never an agent's tool name (the dashboard is not an MCP client).
 */
export function peopleRemedies(err: Pick<ToolError, 'hint' | 'remediation'>): string[] {
  const out: string[] = [];
  if (err.hint) {
    out.push(err.hint);
  }
  for (const r of err.remediation ?? []) {
    if (r.human && !out.includes(r.human)) {
      out.push(r.human);
    }
  }
  if (!out.length) {
    const cli = (err.remediation ?? []).find((r) => r.cli)?.cli;
    if (cli) {
      out.push(`in Terminal: ${cli}`);
    }
  }
  return out;
}

/** The subset of fetch the client uses. */
export type FetchLike = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface OpReply<T> {
  data: T;
  cursor: string;
  warnings: string[];
}

export interface CallOptions {
  signal?: AbortSignal;
  /** An op that runs long by design (the doctor's checks, a build's start): no timeout. */
  long?: boolean;
}

export interface RestClient {
  /** The whole ok reply (data, cursor, warnings); throws OpError on a failed one. */
  call<N extends OpName>(name: N, input: OpInput<N>, opts?: CallOptions): Promise<OpReply<OpOutput<N>>>;
  /** Just the data. */
  op<N extends OpName>(name: N, input: OpInput<N>, opts?: CallOptions): Promise<OpOutput<N>>;
}

export interface RestOptions {
  /** The hub's origin, e.g. http://127.0.0.1:7420; default: the page's own (relative URLs). */
  base?: string;
  fetch?: FetchLike;
  client?: JobOrigin;
  /**
   * ms an op may take before it counts as HUB_UNREACHABLE (none by default). Ops that run long by design (a doctor's
   * checks) pass their own signal to wait longer.
   */
  timeoutMs?: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function createRest(opts: RestOptions = {}): RestClient {
  const base = opts.base ?? '';
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const headers = { 'content-type': 'application/json', [CLIENT_HEADER]: opts.client ?? 'dashboard' };

  async function call<N extends OpName>(name: N, input: OpInput<N>, o: CallOptions = {}): Promise<OpReply<OpOutput<N>>> {
    let res: Awaited<ReturnType<FetchLike>>;
    const timeout = opts.timeoutMs && !o.long ? new AbortController() : null;
    const timer = timeout ? setTimeout(() => timeout.abort(), opts.timeoutMs) : null;
    const signal = timeout ? (o.signal ? AbortSignal.any([o.signal, timeout.signal]) : timeout.signal) : o.signal;
    try {
      res = await doFetch(`${base}/api/v1/op/${name}`, { method: 'POST', headers, body: JSON.stringify(input ?? {}), signal });
    } catch (e) {
      if (o.signal?.aborted) {
        throw e;
      }
      if (timeout?.signal.aborted) {
        throw new OpError({ code: 'HUB_UNREACHABLE', message: 'the hub did not answer in time', retryable: false });
      }
      throw new OpError({ code: 'HUB_UNREACHABLE', message: `the hub does not answer (${(e as Error).message})`, retryable: true });
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new OpError({ code: 'INTERNAL', message: `${name}: HTTP ${res.status} without a Result envelope`, retryable: false });
    }
    if (!isObject(body) || typeof body.ok !== 'boolean') {
      throw new OpError({ code: 'INTERNAL', message: `${name}: HTTP ${res.status} without a Result envelope`, retryable: false });
    }
    const cursor = typeof body.cursor === 'string' ? body.cursor : '';
    if (!body.ok) {
      const err = isObject(body.error) && typeof body.error.code === 'string' ? (body.error as unknown as ToolError) : undefined;
      throw new OpError(err ?? { code: 'INTERNAL', message: `${name} failed (HTTP ${res.status})`, retryable: false }, cursor);
    }
    const warnings = Array.isArray(body.warnings) ? body.warnings.filter((w): w is string => typeof w === 'string') : [];
    return { data: body.data as OpOutput<N>, cursor, warnings };
  }

  return {
    call,
    op: async (name, input, o) => (await call(name, input, o)).data,
  };
}
