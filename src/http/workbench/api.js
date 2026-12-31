// Thin fetch wrapper for the fd-knowledge REST API.
export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

function pagePath(id, suffix = "") {
  const encoded = String(id)
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `/api/knowledge/pages/${encoded}${suffix}`;
}

async function parseResponse(res) {
  const contentType = res.headers.get("content-type") || "";
  let body = null;
  if (contentType.includes("application/json")) {
    body = await res.json().catch(() => null);
  } else {
    body = await res.text().catch(() => "");
  }
  if (!res.ok) {
    const message =
      (body && typeof body === "object" && (body.error || body.message)) ||
      (typeof body === "string" && body.trim()) ||
      `请求失败（HTTP ${res.status}）`;
    throw new ApiError(String(message), res.status, body);
  }
  return body;
}

export async function api(path, options = {}) {
  const { method = "GET", body, headers = {}, signal, cache = "no-store" } = options;
  const init = { method, headers: { ...headers }, signal, cache };
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof FormData || typeof body === "string" || body instanceof ArrayBuffer) {
      init.body = body;
    } else {
      init.body = JSON.stringify(body);
      if (!init.headers["content-type"]) init.headers["content-type"] = "application/json";
    }
  }
  const res = await fetch(path, init);
  return parseResponse(res);
}

export const apiGet = (path) => api(path);
export const apiPost = (path, body) => api(path, { method: "POST", body: body === undefined ? undefined : body });
export const apiPut = (path, body) => api(path, { method: "PUT", body });
export const apiDelete = (path) => api(path, { method: "DELETE" });

export const knowledge = {
  pages: () => apiGet("/api/knowledge/pages"),
  page: (id) => apiGet(pagePath(id)),
  createPage: (body) => apiPost("/api/knowledge/pages", body),
  updatePage: (id, body) => apiPut(pagePath(id), body),
  deletePage: (id) => apiDelete(pagePath(id)),
  verifyPage: (id) => apiPost(pagePath(id, "/verify"), {}),
  publishPage: (id) => apiPost(pagePath(id, "/publish"), {}),
  unpublishPublicPage: (id) => apiDelete(pagePath(id, "/publish-public")),
  publishPublicPage: (id) => apiPost(pagePath(id, "/publish-public"), {}),
  renamePage: (id, to, keepStub) => apiPost(pagePath(id, "/rename"), { to, keepStub }),
  addLink: (id, to) => apiPost(pagePath(id, "/links"), { to }),
  removeLink: (id, to) => apiPost(pagePath(id, "/links"), { to, remove: true }),
  bulk: (body) => apiPost("/api/knowledge/bulk", body),
  types: () => apiGet("/api/knowledge/types"),
  search: (q, limit = 20) =>
    apiGet(`/api/knowledge/search?q=${encodeURIComponent(q)}&limit=${limit}&includeStale=true`),
  stale: (limit = 50) => apiGet(`/api/knowledge/stale?limit=${limit}`),
  reviewQueue: (limit = 50) => apiGet(`/api/knowledge/review/queue?limit=${limit}`),
  reviewAccept: (id) => apiPost(`/api/knowledge/review/accept/${id}`, {}),
  reviewIgnore: (id, reason) => apiPost(`/api/knowledge/review/ignore/${id}`, { reason }),
  health: () => apiGet("/api/knowledge/health"),
  metrics: () => apiGet("/api/knowledge/metrics"),
  graph: () => apiGet("/api/knowledge/graph"),
  digest: () => apiGet("/api/knowledge/digest"),
  digestRun: () => apiPost("/api/knowledge/digest/run", {}),
  map: () => apiPost("/api/knowledge/map", {}),
  reindex: () => apiPost("/api/knowledge/reindex", {}),
  computations: () => apiGet("/api/knowledge/computations"),
  computeLatest: (id) => apiGet(pagePath(id, "/compute")),
  computeRun: (id, inputs = {}) => apiPost(pagePath(id, "/compute"), inputs),
  pageArtifacts: (id) => apiGet(pagePath(id, "/artifacts")),
  attachArtifacts: (id, artifacts) => apiPost(pagePath(id, "/artifacts"), { artifacts }),
  removeArtifact: (id, sha256) => apiDelete(pagePath(id, `/artifacts/${encodeURIComponent(sha256)}`)),
  filePreviewPlan: (name, mime = "") => {
    const qs = new URLSearchParams();
    if (name) qs.set("name", name);
    if (mime) qs.set("mime", mime);
    return apiGet(`/api/file-preview/plan?${qs.toString()}`);
  },
  uploadArtifact: async (file) => {
    const res = await fetch(`/api/knowledge/artifacts?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: file,
    });
    return parseResponse(res);
  },
  publicHealth: () => apiGet("/api/knowledge/public/health"),
  publicPages: () => apiGet("/api/knowledge/public/pages"),
  publicPage: (id) => apiGet(`/api/knowledge/public/pages/${String(id).split("/").map(encodeURIComponent).join("/")}`),
  feeds: () => apiGet("/api/knowledge/feeds"),
  feedCreate: (body) => apiPost("/api/knowledge/feeds", body),
  feedUpdate: (id, body) => apiPut(`/api/knowledge/feeds/${encodeURIComponent(id)}`, body),
  feedRotate: (id) => apiPost(`/api/knowledge/feeds/${encodeURIComponent(id)}/rotate`, {}),
  feedDisable: (id) => apiPost(`/api/knowledge/feeds/${encodeURIComponent(id)}/disable`, {}),
  feedEnable: (id) => apiPost(`/api/knowledge/feeds/${encodeURIComponent(id)}/enable`, {}),
  feedDelete: (id) => apiDelete(`/api/knowledge/feeds/${encodeURIComponent(id)}`),
  exportUrl: "/api/knowledge/export",
  importBundle: async (file, mode) => {
    const res = await fetch(`/api/knowledge/import?mode=${encodeURIComponent(mode)}`, {
      method: "POST",
      headers: { "content-type": "application/gzip" },
      body: file,
    });
    return parseResponse(res);
  },
};

export function artifactUrl(sha256) {
  return `/api/knowledge/artifacts/${encodeURIComponent(sha256)}`;
}