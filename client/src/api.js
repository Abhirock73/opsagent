const read = () => {
  try {
    return JSON.parse(sessionStorage.getItem('session'));
  } catch {
    return null;
  }
};

export const session = {
  set: (data) => sessionStorage.setItem('session', JSON.stringify(data)),
  clear: () => sessionStorage.removeItem('session'),
  user: () => read()?.user ?? null,
};

export async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${read()?.token}` },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') {
    session.clear();
    location.reload();
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
