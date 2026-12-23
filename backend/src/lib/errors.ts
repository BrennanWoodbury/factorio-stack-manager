import { msg, say, t, type Message } from './i18n.js';

/** Application errors that map to specific HTTP responses (see error middleware). Messages come from src/i18n. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    /** More for the page to act on, sent with the message. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class PortPoolExhaustedError extends AppError {
  constructor(kind: string) {
    super(t('errors.port_pool', { kind }), 409, 'PORT_POOL_EXHAUSTED');
  }
}

export class DuplicateSubdomainError extends AppError {
  constructor(subdomain: string) {
    super(t('errors.duplicate_subdomain', { subdomain }), 409, 'DUPLICATE_SUBDOMAIN');
  }
}

export class DuplicateModpackError extends AppError {
  constructor(name: string) {
    super(t('errors.duplicate_template', { name }), 409, 'DUPLICATE_MODPACK');
  }
}

export class DuplicateMapGenTemplateError extends AppError {
  constructor(name: string) {
    super(t('errors.duplicate_preset', { name }), 409, 'DUPLICATE_MAP_TEMPLATE');
  }
}

export class DnsSettingsConflictError extends AppError {
  constructor() {
    super(t('errors.dns_conflict'), 409, 'DNS_SETTINGS_CONFLICT');
  }
}

export class NotFoundError extends AppError {
  /** `what` is the thing, such as msg('things.server'): "Server not found." */
  constructor(what: Message | string = msg('things.resource')) {
    super(t('errors.not_found', { what: typeof what === 'string' ? what : say(what) }), 404, 'NOT_FOUND');
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 400, 'VALIDATION', details);
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, 'CONFLICT');
  }
}

export class DockerError extends AppError {
  constructor(message: string) {
    super(t('errors.docker', { message }), 502, 'DOCKER_ERROR');
  }
}

export class CloudflareError extends AppError {
  constructor(message: string) {
    super(t('errors.cloudflare', { message }), 502, 'CLOUDFLARE_ERROR');
  }
}

export class RconError extends AppError {
  constructor(message: string) {
    super(t('errors.rcon', { message }), 502, 'RCON_ERROR');
  }
}
