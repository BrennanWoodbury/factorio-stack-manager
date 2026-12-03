// Import this first: config.ts needs a password as soon as it loads, and nothing under test reads it.
process.env.ADMIN_PASSWORD ??= 'test-only';
