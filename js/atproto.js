/**
 * Pure vanilla JS ATproto OAuth 2.1 client (PKCE + PAR + DPoP)
 * Strictly scoped to the `lol.popbubbles.score` lexicon.
 */

export const SCORE_COLLECTION = 'lol.popbubbles.score';
export const SCORE_RKEY = 'self';
export const ATPROTO_SCOPE = `atproto repo:${SCORE_COLLECTION}`;

const DB_NAME = 'popbubbles-atproto-v1';
const STORE_NAME = 'kv';
const SESSION_FLAG_KEY = 'popbubbles:hasSession';

const nonceMemory = new Map();

// --- IndexedDB Key-Value Store (holds non-extractable WebCrypto keys & tokens) ---

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// --- WebCrypto & Encoding Utilities ---

function b64urlEncode(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new TextEncoder().encode(String(input));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return b64urlEncode(bytes);
}

async function sha256B64Url(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return b64urlEncode(digest);
}

async function generateDpopKeyPair() {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify']
  );
  const exported = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const publicJwk = {
    kty: exported.kty,
    crv: exported.crv,
    x: exported.x,
    y: exported.y,
  };
  return { keyPair, publicJwk };
}

async function createDpopProof({ keyPair, publicJwk, method, url, nonce, accessToken }) {
  const parsed = new URL(url);
  // RFC 9449: htu MUST strip query and fragment components
  const htu = `${parsed.origin}${parsed.pathname}`;
  const header = {
    alg: 'ES256',
    typ: 'dpop+jwt',
    jwk: publicJwk,
  };
  const payload = {
    jti: randomToken(16),
    htm: method.toUpperCase(),
    htu,
    iat: Math.floor(Date.now() / 1000),
  };
  if (nonce) payload.nonce = nonce;
  if (accessToken) payload.ath = await sha256B64Url(accessToken);

  const signingInput = `${b64urlEncode(JSON.stringify(header))}.${b64urlEncode(JSON.stringify(payload))}`;
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keyPair.privateKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${b64urlEncode(sig)}`;
}

async function getStoredNonce(origin) {
  if (nonceMemory.has(origin)) return nonceMemory.get(origin);
  try {
    const map = (await idbGet('nonces')) || {};
    if (map[origin]) {
      nonceMemory.set(origin, map[origin]);
      return map[origin];
    }
  } catch {
    // Non-fatal
  }
  return null;
}

async function saveNonce(origin, nonce) {
  if (!nonce) return;
  nonceMemory.set(origin, nonce);
  try {
    const map = (await idbGet('nonces')) || {};
    map[origin] = nonce;
    await idbSet('nonces', map);
  } catch {
    // Non-fatal
  }
}

async function dpopFetch(url, options = {}, auth = {}) {
  const { keyPair, publicJwk, accessToken } = auth;
  const method = (options.method || 'GET').toUpperCase();
  const origin = new URL(url).origin;

  const attempt = async (nonce) => {
    const proof = await createDpopProof({
      keyPair,
      publicJwk,
      method,
      url,
      nonce,
      accessToken,
    });
    const headers = new Headers(options.headers || {});
    headers.set('DPoP', proof);
    if (accessToken) {
      headers.set('Authorization', `DPoP ${accessToken}`);
    }
    return fetch(url, { ...options, method, headers });
  };

  const initialNonce = await getStoredNonce(origin);
  let res = await attempt(initialNonce);

  const returnedNonce = res.headers.get('DPoP-Nonce');
  if (returnedNonce) {
    await saveNonce(origin, returnedNonce);
  }

  // RFC 9449 / ATproto mandatory DPoP nonce handshake (400 on AS, 401 on PDS)
  if ((res.status === 400 || res.status === 401) && returnedNonce && returnedNonce !== initialNonce) {
    let shouldRetry = false;
    const wwwAuth = res.headers.get('WWW-Authenticate') || '';
    if (wwwAuth.includes('use_dpop_nonce')) {
      shouldRetry = true;
    } else {
      try {
        const clone = res.clone();
        const body = await clone.json();
        if (body && body.error === 'use_dpop_nonce') {
          shouldRetry = true;
        }
      } catch {
        if (res.status === 401) shouldRetry = true;
      }
    }

    if (shouldRetry) {
      res = await attempt(returnedNonce);
      const retryNonce = res.headers.get('DPoP-Nonce');
      if (retryNonce) await saveNonce(origin, retryNonce);
    }
  }

  return res;
}

// --- Client Metadata & Loopback Config ---

export function getClientConfig() {
  const { protocol, hostname, port, origin } = window.location;
  const redirectUri = `${origin}/`;

  if (protocol === 'https:') {
    return {
      isLoopback: false,
      isLocalhostMismatch: false,
      clientId: `${origin}/client-metadata.json`,
      redirectUri,
      scope: ATPROTO_SCOPE,
    };
  }

  if (hostname === '127.0.0.1' || hostname === '[::1]') {
    const params = new URLSearchParams();
    params.set('redirect_uri', redirectUri);
    params.set('scope', ATPROTO_SCOPE);
    return {
      isLoopback: true,
      isLocalhostMismatch: false,
      clientId: `http://localhost?${params.toString()}`,
      redirectUri,
      scope: ATPROTO_SCOPE,
    };
  }

  const loopbackOrigin = `http://127.0.0.1${port ? `:${port}` : ''}/`;
  return {
    isLoopback: true,
    isLocalhostMismatch: hostname === 'localhost',
    loopbackUrl: loopbackOrigin,
    clientId: `http://localhost?${new URLSearchParams({
      redirect_uri: loopbackOrigin,
      scope: ATPROTO_SCOPE,
    }).toString()}`,
    redirectUri: loopbackOrigin,
    scope: ATPROTO_SCOPE,
  };
}

// --- Identity & PDS Discovery ---

const HANDLE_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const DID_RE = /^did:(plc|web):[a-zA-Z0-9._:%-]+$/;

export function normalizeIdentifier(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('Please enter an Atmosphere handle or DID.');
  if (trimmed.startsWith('did:')) {
    if (!DID_RE.test(trimmed)) {
      throw new Error('That does not look like a valid did:plc or did:web identifier.');
    }
    return { type: 'did', value: trimmed };
  }
  const handle = trimmed.replace(/^@+/, '').toLowerCase();
  if (!HANDLE_RE.test(handle)) {
    throw new Error('Please enter a valid handle like alice.bsky.social or a DID like did:plc:...');
  }
  return { type: 'handle', value: handle };
}

async function resolveHandleToDid(handle) {
  // 1. Public Bluesky AppView handle resolver (fast, CORS-enabled)
  try {
    const res = await fetch(
      `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
      { headers: { Accept: 'application/json' } }
    );
    if (res.ok) {
      const data = await res.json();
      if (data?.did && DID_RE.test(data.did)) return data.did;
    }
  } catch {
    // Fall through to decentralized resolvers
  }

  // 2. DNS-over-HTTPS _atproto.<handle> TXT record
  try {
    const dnsRes = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(`_atproto.${handle}`)}&type=TXT`,
      { headers: { Accept: 'application/dns-json' } }
    );
    if (dnsRes.ok) {
      const dns = await dnsRes.json();
      const answers = Array.isArray(dns.Answer) ? dns.Answer : [];
      for (const ans of answers) {
        const cleaned = String(ans.data || '').replace(/^"|"$/g, '');
        if (cleaned.startsWith('did=')) {
          const did = cleaned.slice(4).trim();
          if (DID_RE.test(did)) return did;
        }
      }
    }
  } catch {
    // Fall through to .well-known
  }

  // 3. Direct HTTPS .well-known/atproto-did
  try {
    const wkRes = await fetch(`https://${handle}/.well-known/atproto-did`);
    if (wkRes.ok) {
      const did = (await wkRes.text()).trim();
      if (DID_RE.test(did)) return did;
    }
  } catch {
    // Failed all resolution methods
  }

  throw new Error(`Could not resolve handle "${handle}". Check spelling and internet connection.`);
}

async function resolveDidDocument(did) {
  let docUrl;
  if (did.startsWith('did:plc:')) {
    docUrl = `https://plc.directory/${encodeURIComponent(did)}`;
  } else if (did.startsWith('did:web:')) {
    const rest = did.slice('did:web:'.length);
    const parts = rest.split(':').map(decodeURIComponent);
    const host = parts[0];
    const path = parts.slice(1).join('/');
    docUrl = path ? `https://${host}/${path}/did.json` : `https://${host}/.well-known/did.json`;
  } else {
    throw new Error('Only did:plc and did:web identifiers are supported.');
  }

  const res = await fetch(docUrl, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`Could not load DID document for ${did} (HTTP ${res.status}).`);
  }
  const doc = await res.json();
  if (doc.id !== did) {
    throw new Error('DID document ID mismatch.');
  }

  const services = Array.isArray(doc.service) ? doc.service : [];
  const pdsService = services.find(
    (s) => s.id === '#atproto_pds' || String(s.id).endsWith('#atproto_pds') || s.type === 'AtprotoPersonalDataServer'
  );
  if (!pdsService || typeof pdsService.serviceEndpoint !== 'string') {
    throw new Error('No ATproto Personal Data Server (PDS) found in DID document.');
  }

  const pdsUrl = new URL(pdsService.serviceEndpoint).origin;
  const aka = Array.isArray(doc.alsoKnownAs) ? doc.alsoKnownAs : [];
  const atHandle = aka.find((v) => typeof v === 'string' && v.startsWith('at://'));
  const handle = atHandle ? atHandle.slice('at://'.length) : did;

  return { did, handle, pdsUrl };
}

export async function resolveIdentity(rawInput) {
  const normalized = normalizeIdentifier(rawInput);
  const did = normalized.type === 'did'
    ? normalized.value
    : await resolveHandleToDid(normalized.value);
  return resolveDidDocument(did);
}

async function discoverOAuthServer(pdsUrl) {
  const prRes = await fetch(`${pdsUrl}/.well-known/oauth-protected-resource`, {
    headers: { Accept: 'application/json' },
  });
  if (!prRes.ok) {
    throw new Error(`PDS at ${pdsUrl} does not advertise ATproto OAuth metadata.`);
  }
  const prMeta = await prRes.json();
  const authServer = Array.isArray(prMeta.authorization_servers) ? prMeta.authorization_servers[0] : null;
  if (!authServer) {
    throw new Error('No authorization server found for this PDS.');
  }

  const asOrigin = new URL(authServer).origin;
  const asRes = await fetch(`${asOrigin}/.well-known/oauth-authorization-server`, {
    headers: { Accept: 'application/json' },
  });
  if (!asRes.ok) {
    throw new Error(`Could not load OAuth authorization server metadata from ${asOrigin}.`);
  }
  const asMeta = await asRes.json();

  if (asMeta.issuer !== authServer && asMeta.issuer !== asOrigin) {
    throw new Error('Authorization server issuer verification failed.');
  }
  if (!asMeta.pushed_authorization_request_endpoint || !asMeta.authorization_endpoint || !asMeta.token_endpoint) {
    throw new Error('Authorization server is missing required ATproto OAuth endpoints (PAR/Auth/Token).');
  }

  return {
    issuer: asMeta.issuer,
    parEndpoint: asMeta.pushed_authorization_request_endpoint,
    authEndpoint: asMeta.authorization_endpoint,
    tokenEndpoint: asMeta.token_endpoint,
  };
}

// --- OAuth Sign-In & Callback ---

export async function startSignIn(rawIdentifier, onProgress) {
  const config = getClientConfig();
  if (config.isLocalhostMismatch) {
    throw new Error(`Please open ${config.loopbackUrl} for local ATproto sign-in (loopback OAuth requires 127.0.0.1).`);
  }

  onProgress?.('Resolving Atmosphere identity...');
  const identity = await resolveIdentity(rawIdentifier);

  onProgress?.('Discovering your PDS OAuth server...');
  const oauthMeta = await discoverOAuthServer(identity.pdsUrl);

  onProgress?.('Preparing scoped OAuth request...');
  const { keyPair, publicJwk } = await generateDpopKeyPair();
  const codeVerifier = randomToken(32);
  const codeChallenge = await sha256B64Url(codeVerifier);
  const state = randomToken(24);

  const pendingAuth = {
    state,
    codeVerifier,
    did: identity.did,
    handle: identity.handle,
    pdsUrl: identity.pdsUrl,
    issuer: oauthMeta.issuer,
    tokenEndpoint: oauthMeta.tokenEndpoint,
    clientId: config.clientId,
    redirectUri: config.redirectUri,
    scope: config.scope,
    dpopKeyPair: keyPair,
    publicJwk,
    createdAt: Date.now(),
  };
  await idbSet('pendingAuth', pendingAuth);

  const parBody = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    scope: config.scope,
    login_hint: identity.handle || identity.did,
  });

  const parRes = await dpopFetch(
    oauthMeta.parEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: parBody.toString(),
    },
    { keyPair, publicJwk }
  );

  if (!parRes.ok) {
    const errText = await parRes.text().catch(() => '');
    await idbDelete('pendingAuth');
    throw new Error(`Authorization server rejected PAR request (${parRes.status}): ${errText.slice(0, 180)}`);
  }

  const parData = await parRes.json();
  if (!parData.request_uri) {
    await idbDelete('pendingAuth');
    throw new Error('Authorization server did not return a request_uri.');
  }

  const authUrl = new URL(oauthMeta.authEndpoint);
  authUrl.searchParams.set('client_id', config.clientId);
  authUrl.searchParams.set('request_uri', parData.request_uri);

  onProgress?.('Redirecting to your ATproto sign-in screen...');
  window.location.assign(authUrl.toString());
}

export function hasOAuthCallbackParams() {
  const params = new URLSearchParams(window.location.search);
  return params.has('code') || params.has('error');
}

export async function handleOAuthCallback() {
  const params = new URLSearchParams(window.location.search);
  const error = params.get('error');
  const errorDescription = params.get('error_description');
  const code = params.get('code');
  const state = params.get('state');
  const iss = params.get('iss');

  // Remove OAuth parameters from address bar immediately
  window.history.replaceState({}, document.title, window.location.pathname);

  const pending = await idbGet('pendingAuth');
  await idbDelete('pendingAuth');

  if (error) {
    throw new Error(errorDescription || `Sign-in canceled (${error}).`);
  }

  if (!code || !state || !pending) {
    throw new Error('Missing or expired OAuth sign-in state. Please try signing in again.');
  }

  if (state !== pending.state) {
    throw new Error('OAuth state mismatch. Sign-in aborted for security.');
  }

  if (iss && iss !== pending.issuer) {
    throw new Error('OAuth issuer mismatch. Sign-in aborted for security.');
  }

  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: pending.redirectUri,
    client_id: pending.clientId,
    code_verifier: pending.codeVerifier,
  });

  const tokenRes = await dpopFetch(
    pending.tokenEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString(),
    },
    { keyPair: pending.dpopKeyPair, publicJwk: pending.publicJwk }
  );

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`Token exchange failed (${tokenRes.status}): ${errText.slice(0, 180)}`);
  }

  const tokens = await tokenRes.json();
  const sub = tokens.sub || pending.did;

  // Verify returned sub belongs to a PDS authorized by this issuer (ATproto OAuth spec requirement)
  let resolved = { did: pending.did, handle: pending.handle, pdsUrl: pending.pdsUrl };
  if (sub !== pending.did) {
    resolved = await resolveDidDocument(sub);
    const verifiedAs = await discoverOAuthServer(resolved.pdsUrl);
    if (verifiedAs.issuer !== pending.issuer) {
      throw new Error('Returned account PDS does not match the authorization server.');
    }
  }

  const grantedScope = String(tokens.scope || '');
  if (!grantedScope.split(/\s+/).includes('atproto')) {
    throw new Error('Authorization server did not grant the required atproto scope.');
  }

  const session = {
    did: resolved.did,
    handle: resolved.handle,
    pdsUrl: resolved.pdsUrl,
    issuer: pending.issuer,
    tokenEndpoint: pending.tokenEndpoint,
    clientId: pending.clientId,
    scope: grantedScope,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || null,
    expiresAt: Date.now() + Math.max(60, Number(tokens.expires_in || 300)) * 1000,
    dpopKeyPair: pending.dpopKeyPair,
    publicJwk: pending.publicJwk,
  };

  await idbSet('session', session);
  localStorage.setItem(SESSION_FLAG_KEY, '1');
  return session;
}

export async function restoreSession() {
  if (localStorage.getItem(SESSION_FLAG_KEY) !== '1') return null;
  try {
    const session = await idbGet('session');
    if (!session || !session.did || !session.accessToken) {
      localStorage.removeItem(SESSION_FLAG_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export async function refreshSession(session) {
  if (!session?.refreshToken) {
    throw new Error('Session expired. Please sign in again.');
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: session.refreshToken,
    client_id: session.clientId,
  });

  const res = await dpopFetch(
    session.tokenEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    { keyPair: session.dpopKeyPair, publicJwk: session.publicJwk }
  );

  if (!res.ok) {
    await signOut();
    throw new Error('Session expired. Please sign in again.');
  }

  const tokens = await res.json();
  const updated = {
    ...session,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || session.refreshToken,
    expiresAt: Date.now() + Math.max(60, Number(tokens.expires_in || 300)) * 1000,
    scope: tokens.scope || session.scope,
  };
  await idbSet('session', updated);
  return updated;
}

export async function signOut() {
  localStorage.removeItem(SESSION_FLAG_KEY);
  try {
    await idbDelete('session');
    await idbDelete('pendingAuth');
  } catch {
    // Non-fatal
  }
}

// --- Score Record Operations (lol.popbubbles.score) ---

export async function lookupPublicScore(rawIdentifier) {
  const identity = await resolveIdentity(rawIdentifier);
  const url = `${identity.pdsUrl}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(identity.did)}&collection=${encodeURIComponent(SCORE_COLLECTION)}&rkey=${SCORE_RKEY}`;

  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 400 || res.status === 404) {
    return { ...identity, record: null };
  }
  if (!res.ok) {
    throw new Error(`Could not read score record (HTTP ${res.status}).`);
  }
  const data = await res.json();
  return { ...identity, record: data?.value || null, uri: data?.uri || null };
}

export async function fetchScore(session) {
  let active = session;
  if (Date.now() > (active.expiresAt || 0) - 30_000 && active.refreshToken) {
    active = await refreshSession(active);
  }

  const url = `${active.pdsUrl}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(active.did)}&collection=${encodeURIComponent(SCORE_COLLECTION)}&rkey=${SCORE_RKEY}`;

  const doGet = (sess) => dpopFetch(
    url,
    { method: 'GET', headers: { Accept: 'application/json' } },
    {
      keyPair: sess.dpopKeyPair,
      publicJwk: sess.publicJwk,
      accessToken: sess.accessToken,
    }
  );

  let res = await doGet(active);
  if (res.status === 401 && active.refreshToken) {
    active = await refreshSession(active);
    res = await doGet(active);
  }

  if (res.status === 400 || res.status === 404) {
    return { session: active, record: null };
  }
  if (!res.ok) {
    throw new Error(`Could not fetch remote score (HTTP ${res.status}).`);
  }
  const data = await res.json();
  return { session: active, record: data?.value || null };
}

export async function saveScore(session, { count, sparkleCount, sheetsCleared }, { lowPriority = true } = {}) {
  let active = session;
  if (Date.now() > (active.expiresAt || 0) - 30_000 && active.refreshToken) {
    active = await refreshSession(active);
  }

  const url = `${active.pdsUrl}/xrpc/com.atproto.repo.putRecord`;
  const payload = {
    repo: active.did,
    collection: SCORE_COLLECTION,
    rkey: SCORE_RKEY,
    record: {
      $type: SCORE_COLLECTION,
      count: Math.max(0, Math.floor(count)),
      sparkleCount: Math.max(0, Math.floor(sparkleCount || 0)),
      sheetsCleared: Math.max(0, Math.floor(sheetsCleared || 0)),
      updatedAt: new Date().toISOString(),
    },
  };

  const doPut = (sess) => {
    const opts = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    };
    // Deprioritize background sync fetches so they never contend with user actions on slow 3G
    if (lowPriority) opts.priority = 'low';
    return dpopFetch(url, opts, {
      keyPair: sess.dpopKeyPair,
      publicJwk: sess.publicJwk,
      accessToken: sess.accessToken,
    });
  };

  let res = await doPut(active);

  if (res.status === 401 && active.refreshToken) {
    active = await refreshSession(active);
    res = await doPut(active);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Could not save score to PDS (${res.status}): ${errText.slice(0, 140)}`);
  }

  const data = await res.json();
  return { session: active, uri: data.uri, cid: data.cid, record: payload.record };
}
