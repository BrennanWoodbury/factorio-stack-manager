import { Router } from 'express';
import { z } from 'zod';
import { ValidationError } from '../lib/errors.js';
import type { ApiKeys } from '../services/apiKeys.js';
import { nameSchema } from '../lib/schemas.js';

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
    const result = newKeySchema.safeParse(req.body);
    if (!result.success) {
      throw new ValidationError('Provide a name between 1 and 100 characters and read or write access');
    }
    res.status(201).json(keys.create(result.data.name, result.data.access));
  });
  router.delete('/:id', (req, res) => {
    keys.revoke(req.params.id);
    res.status(204).end();
  });
  return router;
}
