export interface RetryFetchOptions extends RequestInit {
  retries?: number;
  retryDelayMs?: number;
}

export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  return fetch(input, {
    ...init,
    headers,
  });
}

export async function fetchWithRetry(
  input: RequestInfo | URL,
  options: RetryFetchOptions = {}
): Promise<Response> {
  const { retries = 2, retryDelayMs = 700, ...init } = options;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await apiFetch(input, init);
      if (response.status >= 500 && response.status !== 501 && attempt < retries) {
        await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
        continue;
      }
      return response;
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        throw err;
      }
      lastError = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
        continue;
      }
      throw new Error(
        'Network error while connecting to ZARA AI. Please check your connection and try again.'
      );
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Request failed after retries.');
}
