export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function onUnauthorized(handler: () => void) {
  unauthorizedHandler = handler;
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  // Required by the API on every POST that creates a record. Generate it once when the
  // form opens and pass the same value on retry, so a retried submit cannot create twice.
  idempotencyKey?: string;
};

const NETWORK_MESSAGE = 'Tidak bisa terhubung ke server. Cek koneksi internet, lalu coba lagi.';

export async function api<T>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'network', NETWORK_MESSAGE);
  }

  if (res.status === 204) return undefined as T;

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 401 && path !== '/auth/login' && path !== '/auth/me') {
      unauthorizedHandler?.();
    }
    throw new ApiError(
      res.status,
      err?.code ?? 'http_' + res.status,
      err?.message ?? (res.status >= 500 ? 'Server lagi bermasalah. Coba lagi sebentar.' : NETWORK_MESSAGE),
    );
  }
  return data as T;
}

export function newKey(): string {
  return crypto.randomUUID();
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Ada yang error. Coba lagi.';
}
