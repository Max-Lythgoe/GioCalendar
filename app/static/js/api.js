export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function api(path, { method = "GET", body, silent401 = false } = {}) {
  const options = {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new ApiError("Could not reach the server. Is it still running?", 0);
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const message =
      data && typeof data.error === "string"
        ? data.error
        : `Request failed (${response.status}).`;
    if (response.status === 401 && !silent401) {
      window.dispatchEvent(new CustomEvent("giocalendar:unauthorized"));
    }
    throw new ApiError(message, response.status);
  }
  return data;
}

export async function login(password) {
  return api("/api/login", { method: "POST", body: { password }, silent401: true });
}

export async function logout() {
  return api("/api/logout", { method: "POST", silent401: true });
}

export async function authStatus() {
  return api("/api/auth/status", { silent401: true });
}
