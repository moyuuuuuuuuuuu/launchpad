(function (target) {
  const Connection = {
    async verifyIdentity(publicKey, id, challenge, response, cryptography = globalThis.crypto) {
      if (!publicKey || response?.id !== id || !/^[a-f0-9]{64}$/.test(challenge) || !response.proof || !cryptography?.subtle) return false;
      try {
        const key = await cryptography.subtle.importKey('jwk', publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        const proof = Uint8Array.from(atob(response.proof), ch => ch.charCodeAt(0));
        return await cryptography.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, proof, new TextEncoder().encode('launchpad:' + id + ':' + challenge));
      } catch { return false; }
    },
    privateAddress(address) {
      try { const url = new URL(address); const parts = url.hostname.split('.'); return ['http:','https:'].includes(url.protocol) && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash && parts.length === 4 && parts.every(p => /^\d{1,3}$/.test(p) && +p <= 255) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.)/.test(url.hostname); } catch { return false; }
    }
  };
  target.LaunchpadConnection = Connection;
  if (typeof module !== 'undefined') module.exports = Connection;
})(typeof window === 'undefined' ? globalThis : window);
