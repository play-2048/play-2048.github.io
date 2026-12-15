// Minimal zero-dependency Google OAuth2 service-account JWT helper (RS256).
"use strict";

const crypto = require("crypto");

function base64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function parseServiceAccount(raw) {
  if (!raw || !raw.trim()) return null;
  const sa = JSON.parse(raw);
  if (!sa.client_email || !sa.private_key) {
    throw new Error("Service account JSON must contain client_email and private_key");
  }
  return sa;
}

async function getAccessToken(sa, scope, timeoutMs = 15000) {
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(JSON.stringify({
    iss: sa.client_email,
    scope,
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  }));
  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(sa.private_key));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${signingInput}.${signature}`,
      }),
      signal: controller.signal,
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(`OAuth token exchange failed (HTTP ${res.status}): ${data.error_description || data.error || "unknown error"}`);
    }
    return data.access_token;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { base64Url, parseServiceAccount, getAccessToken };
