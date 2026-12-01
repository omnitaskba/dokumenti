// All configuration comes from environment variables (see .env.example).
// The source is public; nothing secret has a default.

function int(v, def, min = 0) {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n >= min ? n : def;
}

export function loadConfig(env = process.env) {
  return {
    host: env.HOST || '0.0.0.0',
    port: int(env.PORT, 3200, 1),
    dbPath: env.DB_PATH || '/data/dokumenti.db',
    // Header that carries the real client IP. Cloudflare sets CF-Connecting-IP;
    // nginx must pass it through unchanged. Empty = use the socket address.
    clientIpHeader: (env.CLIENT_IP_HEADER ?? 'cf-connecting-ip').toLowerCase(),

    githubToken: env.GITHUB_TOKEN || '',
    githubRepo: env.GITHUB_REPO || 'omnitaskba/dokumenti',
    feedbackDailyCap: int(env.FEEDBACK_DAILY_CAP, 100),
    feedbackPerIp: int(env.FEEDBACK_PER_IP, 5, 1), // per 10 minutes
    diagnosticsPerIp: int(env.DIAGNOSTICS_PER_IP, 30, 1), // per hour

    retentionDays: int(env.RETENTION_DAYS, 90, 1),

    adminPasswordHash: env.ADMIN_PASSWORD_HASH || '',
    // Signs the admin session cookie. If unset a random key is used, which
    // simply logs the admin out on every restart.
    sessionSecret: env.SESSION_SECRET || '',
    sessionHours: int(env.SESSION_HOURS, 12, 1),
  };
}
