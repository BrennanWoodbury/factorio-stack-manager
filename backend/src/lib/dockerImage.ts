import { ValidationError } from './errors.js';

const TAG_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/;
const PATH_COMPONENT = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const DOMAIN_COMPONENT = '[a-zA-Z0-9]+(?:-+[a-zA-Z0-9]+)*';
const REGISTRY_HOST = `(?:${DOMAIN_COMPONENT}(?:\\.${DOMAIN_COMPONENT})*|\\[[a-fA-F0-9:]+\\])`;
const REPOSITORY_RE = new RegExp(`^(?:${REGISTRY_HOST}(?::[0-9]+)?/)?${PATH_COMPONENT}(?:/${PATH_COMPONENT})*$`);

export function cleanImageTag(tag?: string): string {
  const value = (tag ?? '').trim();
  if (value && !TAG_RE.test(value)) {
    throw new ValidationError('Factorio tag must be a valid Docker image tag (e.g. stable, 2.0.55)');
  }
  return value;
}

export function cleanImageRepository(repository?: string): string {
  const value = (repository ?? '').trim();
  if (value && (value.length > 255 || !REPOSITORY_RE.test(value))) {
    throw new ValidationError('Factorio base image must be a Docker repository without a tag or digest (e.g. ghcr.io/example/factorio)');
  }
  return value;
}
