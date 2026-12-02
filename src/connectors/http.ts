export const DEFAULT_CONNECTOR_TIMEOUT_MS = 20_000;

export interface ConnectorHttpOptions {
  /** Injectable fetch implementation so connector tests never touch the network. */
  fetchImpl?: typeof fetch;
  /** Per-request timeout in milliseconds (default 20000). */
  timeoutMs?: number;
}

/**
 * fetch() wrapper shared by the live connectors: applies a hard timeout so a
 * stalled provider cannot hang a CLI run or an MCP tool call indefinitely.
 */
export async function connectorFetch(
  label: string,
  url: string,
  init: RequestInit,
  options: ConnectorHttpOptions = {}
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECTOR_TIMEOUT_MS;

  // A plain timer (not AbortSignal.timeout, whose timer is unreferenced) keeps the
  // process alive until the request settles on every supported Node.js version.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    // Headers arrived: keep guarding the body read, but stop holding the event loop open
    timer.unref();
    return response;
  } catch (err) {
    clearTimeout(timer);
    if (timedOut) {
      throw new Error(`${label} request timed out after ${timeoutMs} ms.`);
    }
    throw err;
  }
}
