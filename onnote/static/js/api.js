// Calls to the local server, and the preferences kept in this browser.

async function request(method, url, body) {
  const init = { method, headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error('OnNote is not running. Start it again and reload this page.');
  }
  if (!res.ok) {
    let detail = `Request failed (${res.status}).`;
    try { detail = (await res.json()).detail || detail; } catch { /* not JSON */ }
    const err = new Error(typeof detail === 'string' ? detail : 'Request failed.');
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  put: (url, body) => request('PUT', url, body),
  patch: (url, body) => request('PATCH', url, body),
  del: (url) => request('DELETE', url),
  upload(files) {
    const form = new FormData();
    for (const f of files) form.append('files', f, f.name);
    return request('POST', '/api/songs/upload', form);
  },
  async arrayBuffer(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Could not load the audio for this song.');
    return res.arrayBuffer();
  },
};

const DEFAULTS = {
  labels: 'solfa',     // do re mi | 1 2 3 | Sa Re Ga
  tolCents: 50,        // how close counts as in tune
  offsetMs: 0,         // extra timing correction on top of the measured audio delay
  micId: '',
  vocal: 0,            // guide vocal off: only the instrumental plays unless the slider is raised
  backing: 0.85,
  lyrics: true,        // show the lyrics strip in Practice
};

export const prefs = {
  ...DEFAULTS,
  load() {
    try {
      const saved = JSON.parse(localStorage.getItem('onnote.prefs') || '{}');
      Object.assign(this, saved);
    } catch { /* keep defaults */ }
    return this;
  },
  set(key, value) {
    this[key] = value;
    const data = {};
    for (const k of Object.keys(DEFAULTS)) data[k] = this[k];
    try { localStorage.setItem('onnote.prefs', JSON.stringify(data)); } catch { /* private mode */ }
  },
};
