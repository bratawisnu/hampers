import { verify } from 'node:crypto';

const certificateUrl = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export function firebaseLogin({ apiKey, authDomain, projectId, appId }) {
  if (!apiKey || !authDomain || !projectId || !appId) return undefined;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]+$/i.test(authDomain)) {
    throw new Error('FIREBASE_AUTH_DOMAIN harus berupa hostname.');
  }

  let certificates;
  let expires = 0;
  let loading;
  function getCertificates() {
    if (Date.now() < expires) return certificates;
    loading ??= (async () => {
      const response = await fetch(certificateUrl, {
        redirect: 'error', signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error('Firebase certificate lookup failed');
      certificates = await response.json();
      const maxAge = Number(/\bmax-age=(\d+)/.exec(response.headers.get('cache-control') || '')?.[1] || 0);
      expires = Date.now() + maxAge * 1000;
      return certificates;
    })().finally(() => { loading = undefined; });
    return loading;
  }

  return {
    config: { apiKey, authDomain, projectId, appId },

    async finish(token) {
      const segments = /^([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(token);
      if (!segments) return null;
      const [, headerSegment, payloadSegment, signature] = segments;
      let header;
      let payload;
      try {
        header = JSON.parse(Buffer.from(headerSegment, 'base64url'));
        payload = JSON.parse(Buffer.from(payloadSegment, 'base64url'));
      } catch {
        return null;
      }
      const now = Math.floor(Date.now() / 1000);
      if (header?.alg !== 'RS256' || typeof header.kid !== 'string' ||
          payload?.aud !== projectId || payload.iss !== 'https://securetoken.google.com/' + projectId ||
          typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128 ||
          !Number.isInteger(payload.exp) || payload.exp <= now ||
          !Number.isInteger(payload.iat) || payload.iat > now ||
          !Number.isInteger(payload.auth_time) || payload.auth_time > now ||
          payload.firebase?.sign_in_provider !== 'google.com' || payload.email_verified !== true ||
          typeof payload.email !== 'string' || !payload.email) return null;

      const googleIdentities = payload.firebase.identities?.['google.com'];
      const sub = Array.isArray(googleIdentities) && googleIdentities.length === 1 ? googleIdentities[0] : null;
      if (typeof sub !== 'string' || !sub || sub.length > 255) return null;

      const keys = await getCertificates();
      if (!Object.hasOwn(keys, header.kid) ||
          !verify('RSA-SHA256', Buffer.from(headerSegment + '.' + payloadSegment), keys[header.kid],
            Buffer.from(signature, 'base64url'))) return null;

      return { sub, email: payload.email };
    }
  };
}
