type ProbeEvent =
  | { event: 'status' | 'passed'; data: { message: string } }
  | { event: 'log'; data: { line: string } }
  | { event: 'failed'; data: { errors: string[] } }
  | { event: 'done'; data: { server: { id: string; name: string } } };

/** Start exactly one probe. Progress uses SSE framing, including comment heartbeats.
 * Reconnecting would submit another operation, so a broken stream is surfaced to the user. */
export async function* draftProbe(
  id: string, create: boolean, start: boolean, signal: AbortSignal,
): AsyncGenerator<ProbeEvent> {
  const response = await fetch(
    `/api/servers/draft/${encodeURIComponent(id)}/test-create?create=${create ? 1 : 0}&start=${start ? 1 : 0}`,
    { method: 'POST', credentials: 'same-origin', signal },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error?.message ?? `Test request failed (HTTP ${response.status})`);
  }
  if (!response.body) throw new Error('Missing test progress stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(pending))) {
        const lines = pending.slice(0, boundary.index).split(/\r?\n/);
        pending = pending.slice(boundary.index + boundary[0].length);
        const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (event && data) yield { event, data: JSON.parse(data) } as ProbeEvent;
      }
      if (done) throw new Error('Lost connection to the test stream.');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
