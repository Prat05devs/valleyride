/**
 * Thin fetch wrapper for the Express API. Unwraps `{ data }`, throws ApiError for `{ error }`.
 * In the browser it sends the httpOnly cookies and retries once after a silent token refresh.
 */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL || (process.env.NODE_ENV === 'production' ? 'https://api.valleyride.in' : 'http://localhost:4000')).replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export interface RequestOptions {
  headers?: HeadersInit;
  cache?: RequestCache;
  next?: RequestInit['next'];
  idempotencyKey?: string;
}

async function request<T>(method: string, path: string, body: unknown, opts: RequestOptions = {}, retried = false): Promise<T> {
  const headers = new Headers(opts.headers);
  const raw = typeof Blob !== 'undefined' && body instanceof Blob; // file uploads go as the raw bytes
  if (body !== undefined) headers.set('Content-Type', raw ? (body as Blob).type || 'application/octet-stream' : 'application/json');
  if (opts.idempotencyKey) headers.set('Idempotency-Key', opts.idempotencyKey);

  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : raw ? (body as Blob) : JSON.stringify(body),
    credentials: 'include',
    cache: opts.cache,
    next: opts.next,
  });

  if (res.status === 401 && typeof window !== 'undefined' && !retried && !path.startsWith('/auth/')) {
    const refreshed = await fetch(`${API_URL}/api/v1/auth/refresh`, { method: 'POST', credentials: 'include' });
    if (refreshed.ok) return request<T>(method, path, body, opts, true);
  }

  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(res.status, e?.code ?? `HTTP_${res.status}`, e?.message ?? res.statusText, e?.details);
  }
  return json.data as T;
}

/** PUT a large file with upload progress (0 to 1), which fetch cannot report. Refreshes the session once, like request(). */
export async function uploadWithProgress<T>(path: string, file: Blob, contentType: string, onProgress: (done: number) => void, signal?: AbortSignal, retried = false): Promise<T> {
  const { status, body } = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `${API_URL}/api/v1${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'The upload was interrupted. Check your connection and try again.'));
    xhr.onabort = () => reject(new ApiError(0, 'ABORTED', 'Upload cancelled.'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
  if (status === 401 && !retried) {
    const refreshed = await fetch(`${API_URL}/api/v1/auth/refresh`, { method: 'POST', credentials: 'include' });
    if (refreshed.ok) return uploadWithProgress<T>(path, file, contentType, onProgress, signal, true);
  }
  let json: { data?: T; error?: { code: string; message: string } } | null = null;
  try { json = JSON.parse(body); } catch { /* a proxy error page */ }
  if (status < 200 || status >= 300) throw new ApiError(status, json?.error?.code ?? `HTTP_${status}`, json?.error?.message ?? 'Could not upload the video. Please try again.');
  return json!.data as T;
}

export const api = {
  get: <T>(path: string, opts?: RequestOptions) => request<T>('GET', path, undefined, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('POST', path, body ?? {}, opts),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PATCH', path, body ?? {}, opts),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PUT', path, body ?? {}, opts),
  delete: <T = void>(path: string, opts?: RequestOptions) => request<T>('DELETE', path, undefined, opts),
  /** PUT a file as the raw request body (model photos). */
  upload: <T>(path: string, file: Blob, opts?: RequestOptions) => request<T>('PUT', path, file, opts),
};

/** Editorial images: "/static/…" paths are served by the API; absolute URLs pass through. */
export const mediaUrl = (u: string) => (u.startsWith('/') ? `${API_URL}${u}` : u);
