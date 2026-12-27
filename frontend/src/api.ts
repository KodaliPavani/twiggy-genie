export function apiRequest(api: string, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(`${api}${path}`, { ...init, headers, credentials: "include" });
}

type McpToolResponse<T> = {
  result?: {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: T;
  };
  error?: { message?: string };
};

export async function callMcpTool<T>(api: string, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`${api}/mcp`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args }
    })
  });
  const raw = await response.text();
  if (!response.ok) {
    let message = `MCP tool ${name} failed (HTTP ${response.status})`;
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.error) message = typeof parsed.error === "string" ? parsed.error : parsed.error.message || message;
    } catch { /* keep fallback message */ }
    throw new Error(message);
  }
  const sseLine = raw.split(/\r?\n/).find(line => line.startsWith("data: "));
  const jsonText = sseLine ? sseLine.slice(6) : raw;
  const payload = JSON.parse(jsonText) as McpToolResponse<T>;
  if (payload.error) throw new Error(payload.error.message || `MCP tool ${name} failed`);
  const result = payload.result;
  if (!result) throw new Error(`MCP tool ${name} returned an empty result`);
  const textContent = (result.content || [])
    .filter(item => item.type === "text" && item.text)
    .map(item => item.text!)
    .join("\n");
  if (result.isError) throw new Error(textContent || `MCP tool ${name} returned an error`);
  if (result.structuredContent) return result.structuredContent;
  if (textContent) return JSON.parse(textContent) as T;
  throw new Error(`MCP tool ${name} returned no structured data`);
}
