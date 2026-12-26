/** Ask the server for something. */
export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { trace: data.trace, status: res.status });
  return data;
}
