import { Router } from 'express';
import { z } from 'zod';
import type { ApiKeys } from '../services/apiKeys.js';
import { nameSchema, parse } from '../lib/schemas.js';
import { t } from '../lib/i18n.js';

const newKeySchema = z.object({
  name: nameSchema,
  access: z.enum(['read', 'write']),
});

export function apiKeysRouter(keys: ApiKeys): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/', (_req, res) => res.json({ keys: keys.list() }));
  router.post('/', (req, res) => {
    const { name, access } = parse(newKeySchema, req.body, t('api_keys.errors.bad_new_key'));
    res.status(201).json(keys.create(name, access));
  });
  router.delete('/:id', (req, res) => {
    keys.revoke(req.params.id);
    res.status(204).end();
  });
  return router;
}
